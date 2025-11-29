// controllers/data.controller.js
const mongoose = require("mongoose");

exports.getCollections = async (req, res) => {
  try {
    const collections = await mongoose.connection.db
      .listCollections()
      .toArray();
    const collectionNames = collections
      .map((c) => c.name)
      .filter(
        (name) => !name.startsWith("system.") && name !== "github-integration"
      );

    res.json({ collections: collectionNames });
  } catch (error) {
    console.error("Get collections error:", error);
    res.status(500).json({ error: "Failed to get collections" });
  }
};

exports.getCollectionFields = async (req, res) => {
  try {
    const { name } = req.params;
    const collection = mongoose.connection.db.collection(name);

    // Get a sample document to extract fields
    const sample = await collection.findOne({});

    if (!sample) {
      return res.json({ fields: [] });
    }

    // Recursively extract all field paths
    const fields = extractFields(sample);

    // Filter out MongoDB internal _id buffer fields and keep only the string _id
    const cleanFields = fields.filter((field) => {
      // Remove _id.buffer.* fields
      if (field.startsWith("_id.buffer")) return false;
      return true;
    });

    console.log(
      `Collection ${name} has ${cleanFields.length} fields (filtered from ${fields.length})`
    );

    res.json({ fields: cleanFields });
  } catch (error) {
    console.error("Get fields error:", error);
    res.status(500).json({ error: "Failed to get collection fields" });
  }
};

exports.getCollectionData = async (req, res) => {
  try {
    const { name } = req.params;

    // Get parameters from query or body (body takes precedence)
    const page = req.body?.page || req.query?.page || 1;
    const pageSize = req.body?.pageSize || req.query?.pageSize || 100;
    const sortField = req.body?.sortField || req.query?.sortField;
    const sortOrder = req.body?.sortOrder || req.query?.sortOrder || "asc";
    const search = req.body?.search || req.query?.search || "";
    const filters = req.body?.filters || {};

    console.log(
      `\n[DATA REQUEST] Collection: ${name}, Page: ${page}, PageSize: ${pageSize}`
    );
    console.log("Request filters (from body):", filters);
    console.log("Search term:", search);

    const collection = mongoose.connection.db.collection(name);

    // Build query
    let query = {};

    // Apply filters from request body
    if (Object.keys(filters).length > 0) {
      console.log("Applying column filters...");
      const filterConditions = [];

      Object.keys(filters).forEach((fieldName) => {
        const filterObj = filters[fieldName];

        // Handle simple string filter (just a value)
        if (typeof filterObj === "string" && filterObj.trim() !== "") {
          const filterStr = filterObj.trim();
          console.log(`  Filter: ${fieldName} contains "${filterStr}"`);

          // Use aggregation to safely convert any field type to string
          filterConditions.push({
            $expr: {
              $regexMatch: {
                input: {
                  $convert: {
                    to: "string",
                    input: `$${fieldName}`,
                    onError: "", // Return empty string if conversion fails
                    onNull: "", // Return empty string if field is null
                  },
                },
                regex: filterStr,
                options: "i",
              },
            },
          });
        }
        // Handle complex filter object from ag-Grid
        else if (typeof filterObj === "object" && filterObj.filter) {
          const filterType = filterObj.type || "contains";
          const filterCondition = filterObj.filter;

          if (!filterCondition || filterCondition.trim() === "") {
            return; // Skip empty filters
          }

          const filterStr = filterCondition.trim();
          console.log(`  Filter: ${fieldName} ${filterType} "${filterStr}"`);

          let condition;
          const convertField = {
            $convert: {
              to: "string",
              input: `$${fieldName}`,
              onError: "",
              onNull: "",
            },
          };

          if (filterType === "contains" || !filterType) {
            condition = {
              $expr: {
                $regexMatch: {
                  input: convertField,
                  regex: filterStr,
                  options: "i",
                },
              },
            };
          } else if (filterType === "equals") {
            condition = {
              $expr: {
                $eq: [convertField, filterStr],
              },
            };
          } else if (filterType === "startsWith") {
            condition = {
              $expr: {
                $regexMatch: {
                  input: convertField,
                  regex: `^${filterStr}`,
                  options: "i",
                },
              },
            };
          } else if (filterType === "endsWith") {
            condition = {
              $expr: {
                $regexMatch: {
                  input: convertField,
                  regex: `${filterStr}$`,
                  options: "i",
                },
              },
            };
          } else if (filterType === "notContains") {
            condition = {
              $expr: {
                $not: {
                  $regexMatch: {
                    input: convertField,
                    regex: filterStr,
                    options: "i",
                  },
                },
              },
            };
          } else if (filterType === "notEqual") {
            condition = {
              $expr: {
                $ne: [convertField, filterStr],
              },
            };
          } else {
            // Default to contains
            condition = {
              $expr: {
                $regexMatch: {
                  input: convertField,
                  regex: filterStr,
                  options: "i",
                },
              },
            };
          }

          if (condition) {
            filterConditions.push(condition);
          }
        }
      });

      // Combine all filter conditions with AND
      if (filterConditions.length > 0) {
        if (filterConditions.length === 1) {
          query = filterConditions[0];
        } else {
          query = { $and: filterConditions };
        }
      }

      console.log(
        "Filters applied for fields:",
        Object.keys(filters).join(", ")
      );
    }

    // Apply global search across all fields
    if (search && search.trim() !== "") {
      console.log("Applying global search:", search);
      const searchValue = search.trim();
      const sampleDoc = await collection.findOne({});
      if (sampleDoc) {
        const fields = extractFields(sampleDoc);
        const searchConditions = fields
          .filter((f) => !f.includes("_id") && !f.includes("buffer")) // Skip ID and buffer fields
          .map((field) => {
            // Use $convert with onError to safely handle arrays and other non-convertible types
            return {
              $expr: {
                $regexMatch: {
                  input: {
                    $convert: {
                      to: "string",
                      input: `$${field}`,
                      onError: "", // Return empty string if conversion fails (e.g., arrays)
                      onNull: "", // Return empty string if field is null
                    },
                  },
                  regex: searchValue,
                  options: "i",
                },
              },
            };
          });

        if (searchConditions.length > 0) {
          const searchQuery = { $or: searchConditions };

          // Combine with existing filters
          if (Object.keys(query).length > 0) {
            if (query.$and) {
              query.$and.push(searchQuery);
            } else if (query.$or) {
              query = { $and: [query, searchQuery] };
            } else {
              query = { $and: [query, searchQuery] };
            }
          } else {
            query = searchQuery;
          }

          console.log(
            "Global search applied across",
            searchConditions.length,
            "fields"
          );
        }
      }
    }

    console.log("Final MongoDB query:", JSON.stringify(query, null, 2));

    // Build sort
    const sort = {};
    if (sortField) {
      sort[sortField] = sortOrder === "desc" ? -1 : 1;
    }

    // Execute query with pagination
    const skip = (parseInt(page) - 1) * parseInt(pageSize);
    const limit = parseInt(pageSize);

    console.log("Skip:", skip, "Limit:", limit);

    // Debug: Check if query is empty or what it contains
    if (Object.keys(query).length === 0) {
      console.log("DEBUG: Empty query - will return all documents");
    } else {
      console.log("DEBUG: Query keys:", Object.keys(query));
    }

    // Test query without pagination first to see total count
    const totalBeforePagination = await collection.countDocuments(query);
    console.log(
      "DEBUG: Total documents matching query:",
      totalBeforePagination
    );

    // If no results but we have filters, let's check a sample document
    if (totalBeforePagination === 0 && Object.keys(filters).length > 0) {
      const sampleDoc = await collection.findOne({});
      if (sampleDoc) {
        console.log("DEBUG: Sample document structure:");
        console.log(JSON.stringify(sampleDoc, null, 2).substring(0, 500));

        // Check specific field
        const fields = Object.keys(filters);
        fields.forEach((fieldName) => {
          const fieldValue = sampleDoc[fieldName];
          console.log(
            `DEBUG: Sample ${fieldName} value:`,
            fieldValue,
            "Type:",
            typeof fieldValue
          );
        });
      }
    }

    const [data, total] = await Promise.all([
      collection.find(query).sort(sort).skip(skip).limit(limit).toArray(),
      collection.countDocuments(query),
    ]);

    console.log(
      "Query execution - Found:",
      data.length,
      "documents out of total:",
      total
    );

    // Convert MongoDB documents to plain objects and serialize ObjectIds
    const serializedData = data.map((doc) => {
      const plainDoc = JSON.parse(JSON.stringify(doc));
      // Convert _id to string if it exists
      if (doc._id) {
        plainDoc._id = doc._id.toString();
      }
      return plainDoc;
    });

    res.json({
      data: serializedData,
      total,
      page: parseInt(page),
      pageSize: parseInt(pageSize),
      totalPages: Math.ceil(total / parseInt(pageSize)),
    });
  } catch (error) {
    console.error("Get collection data error:", error);
    res
      .status(500)
      .json({ error: "Failed to get collection data", message: error.message });
  }
};

// Helper function to extract all field paths from an object
function extractFields(obj, prefix = "") {
  let fields = [];

  for (const key in obj) {
    if (obj.hasOwnProperty(key)) {
      const value = obj[key];
      const fieldPath = prefix ? `${prefix}.${key}` : key;

      // Skip internal buffer fields from ObjectId
      if (key === "buffer" || key === "_bsontype") {
        continue;
      }

      if (
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        !(value instanceof Date)
      ) {
        // Check if it's a MongoDB ObjectId (has _bsontype property)
        if (value._bsontype === "ObjectId") {
          // Just add the field path, don't recurse into ObjectId
          fields.push(fieldPath);
        } else {
          // Nested object - recurse
          fields = fields.concat(extractFields(value, fieldPath));
        }
      } else if (
        Array.isArray(value) &&
        value.length > 0 &&
        typeof value[0] === "object"
      ) {
        // Array of objects - get fields from first element
        fields.push(fieldPath);
        fields = fields.concat(extractFields(value[0], fieldPath));
      } else {
        // Simple field
        fields.push(fieldPath);
      }
    }
  }

  return fields;
}
