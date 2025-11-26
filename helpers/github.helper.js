// helpers/github.helper.js
const axios = require("axios");
const mongoose = require("mongoose");

const GITHUB_API = "https://api.github.com";

// Helper to make GitHub API calls with rate limiting handling
async function githubRequest(url, token, params = {}) {
  try {
    const response = await axios.get(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
      params,
    });
    return response.data;
  } catch (error) {
    if (
      error.response?.status === 403 &&
      error.response?.headers["x-ratelimit-remaining"] === "0"
    ) {
      const resetTime =
        parseInt(error.response.headers["x-ratelimit-reset"]) * 1000;
      const waitTime = resetTime - Date.now();
      console.log(`Rate limit hit. Waiting ${waitTime}ms`);
      await new Promise((resolve) => setTimeout(resolve, waitTime + 1000));
      return githubRequest(url, token, params);
    }
    throw error;
  }
}

// Paginated fetch with async iteration
async function* fetchPaginated(url, token, extraParams = {}, perPage = 100) {
  let page = 1;
  let hasMore = true;

  while (hasMore) {
    const params = { per_page: perPage, page, ...extraParams };
    const data = await githubRequest(url, token, params);

    if (Array.isArray(data) && data.length > 0) {
      yield data;
      page++;
      hasMore = data.length === perPage;
    } else {
      hasMore = false;
    }

    // Avoid clogging event loop
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function syncGitHubData(token, username) {
  console.log("========================================");
  console.log("Starting GitHub data sync...");
  console.log("Username:", username);
  console.log("========================================");

  try {
    // Fetch organizations (user's orgs)
    console.log("\n[1/6] Fetching organizations...");
    const orgs = await githubRequest(`${GITHUB_API}/user/orgs`, token);
    console.log(`Response: Found ${orgs.length} organizations`);

    if (orgs.length > 0) {
      console.log("Organizations:", orgs.map((o) => o.login).join(", "));
    } else {
      console.log("⚠️ WARNING: No organizations found!");
    }

    const orgCollection = mongoose.connection.db.collection("organizations");

    if (orgs.length > 0) {
      await orgCollection.deleteMany({});
      await orgCollection.insertMany(
        orgs.map((org) => ({
          ...org,
          syncedAt: new Date(),
        }))
      );
      console.log(`✅ Saved ${orgs.length} organizations to database`);
    } else {
      console.log("⚠️ Skipping organization save - no orgs found");
      console.log(
        "💡 TIP: Make sure you granted organization access in GitHub settings"
      );
    }

    // Fetch repos for each organization
    console.log("\n[2/6] Fetching repositories...");
    const repoCollection = mongoose.connection.db.collection("repositories");
    await repoCollection.deleteMany({});

    let totalRepos = 0;

    // If no orgs, try fetching user's personal repos
    if (orgs.length === 0) {
      console.log("Fetching user personal repositories (no orgs found)...");
      for await (const repos of fetchPaginated(
        `${GITHUB_API}/user/repos`,
        token,
        {},
        100
      )) {
        if (repos.length > 0) {
          await repoCollection.insertMany(
            repos.map((repo) => ({
              ...repo,
              organization: username,
              syncedAt: new Date(),
            }))
          );
          totalRepos += repos.length;
          console.log(
            `  └─ Saved ${repos.length} repos (total: ${totalRepos})`
          );
        }
      }
      console.log(`✅ Saved ${totalRepos} personal repos to database`);
    } else {
      // Fetch repos for organizations
      for (const org of orgs) {
        console.log(`  Fetching repos for: ${org.login}`);

        let orgRepoCount = 0;
        for await (const repos of fetchPaginated(
          `${GITHUB_API}/orgs/${org.login}/repos`,
          token,
          {},
          100
        )) {
          if (repos.length > 0) {
            await repoCollection.insertMany(
              repos.map((repo) => ({
                ...repo,
                organization: org.login,
                syncedAt: new Date(),
              }))
            );
            orgRepoCount += repos.length;
            totalRepos += repos.length;
            console.log(
              `    └─ Saved ${repos.length} repos (org total: ${orgRepoCount})`
            );
          }
        }
        console.log(`  ✅ ${org.login}: ${orgRepoCount} repos`);
      }
      console.log(`✅ Total repos saved: ${totalRepos}`);
    }

    if (totalRepos === 0) {
      console.log("⚠️ WARNING: No repositories found!");
      console.log("💡 TIP: Make sure your organization has repositories");
      console.log("========================================");
      console.log("Sync completed (no data to process)");
      console.log("========================================");
      return;
    }

    // Fetch commits, pulls, issues for each repo
    console.log("\n[3/6] Fetching repository data...");
    const allRepos = await repoCollection.find({}).toArray();
    console.log(`Processing ${allRepos.length} repositories...`);

    const commitCollection = mongoose.connection.db.collection("commits");
    const pullCollection = mongoose.connection.db.collection("pulls");
    const issueCollection = mongoose.connection.db.collection("issues");

    await commitCollection.deleteMany({});
    await pullCollection.deleteMany({});
    await issueCollection.deleteMany({});

    let repoIndex = 0;
    for (const repo of allRepos) {
      repoIndex++;
      console.log(
        `\n  [${repoIndex}/${allRepos.length}] Processing: ${repo.full_name}`
      );

      // Fetch commits
      console.log(`    [3a] Fetching commits...`);
      try {
        let commitCount = 0;
        for await (const commits of fetchPaginated(
          `${GITHUB_API}/repos/${repo.full_name}/commits`,
          token,
          {},
          100
        )) {
          if (commits.length > 0) {
            await commitCollection.insertMany(
              commits.map((commit) => ({
                ...commit,
                repository: repo.full_name,
                organization: repo.organization,
                syncedAt: new Date(),
              }))
            );
            commitCount += commits.length;
            console.log(
              `      └─ Saved ${commits.length} commits (total: ${commitCount})`
            );
          }
        }
        console.log(`    ✅ Total commits: ${commitCount}`);
      } catch (error) {
        if (error.response?.status === 409) {
          console.log(`    ⚠️ Repository is empty (no commits yet)`);
        } else {
          console.error(`    ❌ Error fetching commits:`, error.message);
        }
      }

      // Fetch pull requests
      console.log(`    [3b] Fetching pull requests...`);
      try {
        let pullCount = 0;
        for await (const pulls of fetchPaginated(
          `${GITHUB_API}/repos/${repo.full_name}/pulls`,
          token,
          { state: "all" }
        )) {
          if (pulls.length > 0) {
            await pullCollection.insertMany(
              pulls.map((pull) => ({
                ...pull,
                repository: repo.full_name,
                organization: repo.organization,
                syncedAt: new Date(),
              }))
            );
            pullCount += pulls.length;
            console.log(
              `      └─ Saved ${pulls.length} PRs (total: ${pullCount})`
            );
          }
        }
        console.log(`    ✅ Total pull requests: ${pullCount}`);
      } catch (error) {
        console.error(`    ❌ Error fetching pulls:`, error.message);
      }

      // Fetch issues
      console.log(`    [3c] Fetching issues...`);
      try {
        let issueCount = 0;
        for await (const issues of fetchPaginated(
          `${GITHUB_API}/repos/${repo.full_name}/issues`,
          token,
          { state: "all" }
        )) {
          if (issues.length > 0) {
            // Filter out pull requests (GitHub returns PRs as issues too)
            const pureIssues = issues.filter((issue) => !issue.pull_request);

            if (pureIssues.length > 0) {
              await issueCollection.insertMany(
                pureIssues.map((issue) => ({
                  ...issue,
                  repository: repo.full_name,
                  organization: repo.organization,
                  syncedAt: new Date(),
                }))
              );
              issueCount += pureIssues.length;
              console.log(
                `      └─ Saved ${pureIssues.length} issues (total: ${issueCount})`
              );
            }
          }
        }
        console.log(`    ✅ Total issues: ${issueCount}`);
      } catch (error) {
        console.error(`    ❌ Error fetching issues:`, error.message);
      }

      // Avoid clogging event loop between repos
      await new Promise((resolve) => setImmediate(resolve));
    }

    // Fetch organization members
    console.log("\n[4/6] Fetching organization members...");
    const userCollection = mongoose.connection.db.collection("users");
    await userCollection.deleteMany({});

    if (orgs.length === 0) {
      console.log("No organizations - fetching authenticated user info...");
      try {
        const user = await githubRequest(`${GITHUB_API}/user`, token);
        await userCollection.insertOne({
          ...user,
          organization: username,
          syncedAt: new Date(),
        });
        console.log(`✅ Saved user: ${user.login}`);
      } catch (error) {
        console.error(`❌ Error fetching user:`, error.message);
      }
    } else {
      for (const org of orgs) {
        console.log(`  Fetching members for: ${org.login}`);

        try {
          let memberCount = 0;
          for await (const members of fetchPaginated(
            `${GITHUB_API}/orgs/${org.login}/members`,
            token,
            {},
            100
          )) {
            if (members.length > 0) {
              await userCollection.insertMany(
                members.map((member) => ({
                  ...member,
                  organization: org.login,
                  syncedAt: new Date(),
                }))
              );
              memberCount += members.length;
              console.log(
                `    └─ Saved ${members.length} members (total: ${memberCount})`
              );
            }
          }
          console.log(`  ✅ ${org.login}: ${memberCount} members`);
        } catch (error) {
          console.error(
            `  ❌ Error fetching members for ${org.login}:`,
            error.message
          );
        }
      }
    }

    console.log("\n========================================");
    console.log("🎉 GitHub data sync completed successfully!");
    console.log("========================================");
  } catch (error) {
    console.error("\n========================================");
    console.error("❌ SYNC FAILED");
    console.error("Error:", error.message);
    console.error("Stack:", error.stack);
    console.error("========================================");
    throw error;
  }
}

module.exports = {
  syncGitHubData,
  githubRequest,
  fetchPaginated,
};
