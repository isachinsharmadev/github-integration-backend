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
    const {
      page = 1,
      pageSize = 100,
      sortField,
      sortOrder = "asc",
      search = "",
      filters = "{}",
    } = req.query;

    console.log(
      `\n[DATA REQUEST] Collection: ${name}, Page: ${page}, PageSize: ${pageSize}`
    );
    console.log("Query params:", { sortField, sortOrder, search, filters });

    const collection = mongoose.connection.db.collection(name);

    // Build query
    let query = {};

    // Apply filters
    try {
      const parsedFilters = JSON.parse(filters);
      Object.keys(parsedFilters).forEach((key) => {
        const value = parsedFilters[key];
        if (value && value.trim() !== "") {
          // Support nested fields
          query[key] = { $regex: value, $options: "i" };
        }
      });
    } catch (e) {
      console.error("Filter parse error:", e);
    }

    // Apply global search across all fields
    if (search && search.trim() !== "") {
      const sampleDoc = await collection.findOne({});
      if (sampleDoc) {
        const fields = extractFields(sampleDoc);
        const searchConditions = fields
          .filter((f) => !f.includes("_id")) // Skip ID fields
          .map((field) => ({
            [field]: { $regex: search, $options: "i" },
          }));

        if (searchConditions.length > 0) {
          query = { $and: [query, { $or: searchConditions }] };
        }
      }
    }

    console.log("MongoDB query:", JSON.stringify(query, null, 2));

    // Build sort
    const sort = {};
    if (sortField) {
      sort[sortField] = sortOrder === "desc" ? -1 : 1;
    }

    // Execute query with pagination
    const skip = (parseInt(page) - 1) * parseInt(pageSize);
    const limit = parseInt(pageSize);

    console.log("Skip:", skip, "Limit:", limit);

    const [data, total] = await Promise.all([
      collection.find(query).sort(sort).skip(skip).limit(limit).toArray(),
      collection.countDocuments(query),
    ]);

    console.log("Results: Found", data.length, "documents, Total:", total);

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
