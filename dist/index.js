// server/index.ts
import express from "express";
import { createServer } from "http";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import cors from "cors";

// server/routes/inhalers.ts
import { Router } from "express";

// server/models/Inhaler.ts
import { Schema, model } from "mongoose";
var HashEventSchema = new Schema({
  hash: { type: String, required: true },
  event: {
    type: String,
    required: true,
    enum: ["DONATED", "VERIFIED", "PICKED_UP", "DELIVERED", "REJECTED", "DISPOSED"]
  },
  actor_id: { type: String, required: true },
  timestamp: { type: String, required: true },
  gps: {
    lat: { type: Number, required: false },
    lng: { type: Number, required: false }
  }
}, { _id: false });
var InhalerSchema = new Schema({
  id: { type: String, default: () => `VIX-${Math.floor(1e4 + Math.random() * 9e4)}`, unique: true },
  type: { type: String, required: true },
  expiry: { type: String, required: true },
  quantity: { type: Number, default: 1 },
  condition: { type: String, required: false },
  reason: { type: String, required: false },
  donorName: { type: String, required: false },
  donorContact: { type: String, required: false },
  donorLocation: { type: String, required: false },
  status: {
    type: String,
    default: "PENDING",
    enum: ["PENDING", "VERIFIED", "OUT_FOR_DELIVERY", "DELIVERED", "REJECTED"]
  },
  current_hash: { type: String, required: true },
  hash_chain: [HashEventSchema]
}, {
  timestamps: true
});
var Inhaler_default = model("Inhaler", InhalerSchema);

// server/utils/hashChain.ts
import * as crypto from "crypto";
var HashChain = class {
  static SYSTEM_SALT = "VIX_SYSTEM_SALT_2024_SECURE";
  static generateInitialHash(inhalerId, timestamp) {
    const data = `${inhalerId}${timestamp}${this.SYSTEM_SALT}`;
    return crypto.createHash("sha256").update(data).digest("hex");
  }
  static generateNextHash(previousHash, actorId, timestamp, eventType) {
    const data = `${previousHash}${actorId}${timestamp}${eventType}`;
    return crypto.createHash("sha256").update(data).digest("hex");
  }
  static validateHash(currentHash, previousHash, actorId, timestamp, eventType) {
    const expectedHash = this.generateNextHash(previousHash, actorId, timestamp, eventType);
    return crypto.timingSafeEqual(
      Buffer.from(currentHash, "hex"),
      Buffer.from(expectedHash, "hex")
    );
  }
  static validateChain(hashChain) {
    if (hashChain.length === 0) return true;
    const firstEvent = hashChain[0];
    const expectedFirstHash = this.generateInitialHash(
      firstEvent.inhaler_id || "unknown",
      firstEvent.timestamp
    );
    if (firstEvent.hash !== expectedFirstHash) return false;
    for (let i = 1; i < hashChain.length; i++) {
      const currentEvent = hashChain[i];
      const previousEvent = hashChain[i - 1];
      const isValid = this.validateHash(
        currentEvent.hash,
        previousEvent.hash,
        currentEvent.actor_id,
        currentEvent.timestamp,
        currentEvent.event
      );
      if (!isValid) return false;
    }
    return true;
  }
};

// server/utils/qrGenerator.ts
import QRCode from "qrcode";
import { jsPDF } from "jspdf";
var QRGenerator = class {
  static async generateQRContent(data) {
    const content = JSON.stringify({
      id: data.id,
      hash: data.hash,
      status: data.status,
      expiry: data.expiry
    });
    return await QRCode.toDataURL(content, { width: 300 });
  }
  static async generateStickerPDF(inhalers) {
    const doc = new jsPDF({
      orientation: "portrait",
      unit: "mm",
      format: "a4"
    });
    const pageWidth = doc.internal.pageSize.width;
    const pageHeight = doc.internal.pageSize.height;
    const stickerWidth = 70;
    const stickerHeight = 50;
    const margin = 10;
    const cols = Math.floor((pageWidth - 2 * margin) / stickerWidth);
    const rows = Math.floor((pageHeight - 2 * margin) / stickerHeight);
    let x = margin;
    let y = margin;
    let stickerIndex = 0;
    for (const inhaler of inhalers) {
      if (stickerIndex > 0 && stickerIndex % (cols * rows) === 0) {
        doc.addPage();
        x = margin;
        y = margin;
      }
      doc.setDrawColor(0);
      doc.rect(x, y, stickerWidth, stickerHeight);
      if (inhaler.qrDataUrl) {
        doc.addImage(inhaler.qrDataUrl, "PNG", x + 5, y + 5, 25, 25);
      }
      doc.setFontSize(8);
      doc.text(`ID: ${inhaler.id}`, x + 35, y + 10);
      doc.text(`Type: ${inhaler.type}`, x + 35, y + 15);
      doc.text(`Expiry: ${inhaler.expiry}`, x + 35, y + 20);
      doc.text("VIX - Verified Inhaler Exchange", x + 5, y + 45);
      const col = stickerIndex % cols;
      const row = Math.floor(stickerIndex / cols) % rows;
      if (col === cols - 1) {
        x = margin;
        y += stickerHeight + 5;
      } else {
        x += stickerWidth + 5;
      }
      stickerIndex++;
    }
    return doc.output("arraybuffer");
  }
  static parseQRContent(content) {
    try {
      const parsed = JSON.parse(content);
      return {
        id: parsed.id,
        hash: parsed.hash,
        status: parsed.status,
        expiry: parsed.expiry
      };
    } catch (error) {
      throw new Error("Invalid QR code content");
    }
  }
};

// server/routes/inhalers.ts
var router = Router();
router.post("/donate", async (req, res) => {
  try {
    const { type, expiry, donorName, donorContact, donorLocation, quantity, condition, reason } = req.body;
    const timestamp = (/* @__PURE__ */ new Date()).toISOString();
    const initialHash = HashChain.generateInitialHash(`VIX-${Date.now()}`, timestamp);
    const inhaler = new Inhaler_default({
      type,
      expiry,
      current_hash: initialHash,
      hash_chain: [{
        hash: initialHash,
        event: "DONATED",
        actor_id: "donor_system",
        timestamp,
        gps: null
      }]
    });
    await inhaler.save();
    const qrDataUrl = await QRGenerator.generateQRContent({
      id: inhaler.id,
      hash: inhaler.current_hash,
      status: inhaler.status,
      expiry: inhaler.expiry
    });
    const pdfBuffer = await QRGenerator.generateStickerPDF([{
      id: inhaler.id,
      qrDataUrl,
      type: inhaler.type,
      expiry: inhaler.expiry
    }]);
    res.status(201).json({
      success: true,
      inhaler: {
        id: inhaler.id,
        type: inhaler.type,
        expiry: inhaler.expiry,
        status: inhaler.status,
        current_hash: inhaler.current_hash
      },
      qrDataUrl,
      pdf: pdfBuffer.toString("base64")
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Donation failed" });
  }
});
router.post("/verify/:inhalerId", async (req, res) => {
  try {
    const { inhalerId } = req.params;
    const { clinicId, action, gps } = req.body;
    const timestamp = (/* @__PURE__ */ new Date()).toISOString();
    const inhaler = await Inhaler_default.findOne({ id: inhalerId });
    if (!inhaler) {
      return res.status(404).json({ success: false, error: "Inhaler not found" });
    }
    const isValid = HashChain.validateChain(inhaler.hash_chain);
    if (!isValid) {
      return res.status(400).json({ success: false, error: "Hash chain validation failed" });
    }
    let newStatus;
    let eventType;
    if (action === "approve") {
      newStatus = "VERIFIED";
      eventType = "VERIFIED";
    } else if (action === "reject") {
      newStatus = "REJECTED";
      eventType = "REJECTED";
    } else {
      return res.status(400).json({ success: false, error: "Invalid action" });
    }
    const newHash = HashChain.generateNextHash(
      inhaler.current_hash,
      clinicId,
      timestamp,
      eventType
    );
    inhaler.status = newStatus;
    inhaler.current_hash = newHash;
    inhaler.hash_chain.push({
      hash: newHash,
      event: eventType,
      actor_id: clinicId,
      timestamp,
      gps: gps || null
    });
    await inhaler.save();
    const qrDataUrl = await QRGenerator.generateQRContent({
      id: inhaler.id,
      hash: inhaler.current_hash,
      status: inhaler.status,
      expiry: inhaler.expiry
    });
    res.json({
      success: true,
      inhaler: {
        id: inhaler.id,
        status: inhaler.status,
        current_hash: inhaler.current_hash
      },
      qrDataUrl
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Verification failed" });
  }
});
router.post("/scan", async (req, res) => {
  try {
    const { qrContent, actorId, eventType, gps } = req.body;
    const timestamp = (/* @__PURE__ */ new Date()).toISOString();
    const parsedContent = QRGenerator.parseQRContent(qrContent);
    const inhaler = await Inhaler_default.findOne({ id: parsedContent.id });
    if (!inhaler) {
      return res.status(404).json({ success: false, error: "Inhaler not found" });
    }
    if (inhaler.current_hash !== parsedContent.hash) {
      return res.status(400).json({
        success: false,
        error: "Hash mismatch - potential tampering detected"
      });
    }
    const isValid = HashChain.validateChain(inhaler.hash_chain);
    if (!isValid) {
      return res.status(400).json({
        success: false,
        error: "Hash chain validation failed - tampering detected"
      });
    }
    const newHash = HashChain.generateNextHash(
      inhaler.current_hash,
      actorId,
      timestamp,
      eventType
    );
    inhaler.current_hash = newHash;
    inhaler.hash_chain.push({
      hash: newHash,
      event: eventType,
      actor_id: actorId,
      timestamp,
      gps: gps || null
    });
    switch (eventType) {
      case "PICKED_UP":
        inhaler.status = "OUT_FOR_DELIVERY";
        break;
      case "DELIVERED":
        inhaler.status = "DELIVERED";
        break;
      case "DISPOSED":
        inhaler.status = "REJECTED";
        break;
    }
    await inhaler.save();
    const newQRDataUrl = await QRGenerator.generateQRContent({
      id: inhaler.id,
      hash: inhaler.current_hash,
      status: inhaler.status,
      expiry: inhaler.expiry
    });
    res.json({
      success: true,
      inhaler: {
        id: inhaler.id,
        status: inhaler.status,
        current_hash: inhaler.current_hash,
        hash_chain: inhaler.hash_chain
      },
      qrDataUrl: newQRDataUrl
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Scan validation failed" });
  }
});
router.get("/:id", async (req, res) => {
  try {
    const inhaler = await Inhaler_default.findOne({ id: req.params.id });
    if (!inhaler) {
      return res.status(404).json({ success: false, error: "Inhaler not found" });
    }
    res.json({
      success: true,
      inhaler: {
        id: inhaler.id,
        type: inhaler.type,
        expiry: inhaler.expiry,
        status: inhaler.status,
        current_hash: inhaler.current_hash,
        hash_chain: inhaler.hash_chain,
        createdAt: inhaler.createdAt,
        updatedAt: inhaler.updatedAt
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Failed to retrieve inhaler" });
  }
});
var inhalers_default = router;

// server/routes/patients.ts
import { Router as Router2 } from "express";

// server/models/PatientRequest.ts
var UrgencyEngine = class {
  static calculateScore(factors) {
    let score = 0;
    const explanations = [];
    if (factors.age_group === "UNDER_5") {
      score += 30;
      explanations.push("child patient (+30)");
    } else if (factors.age_group === "OVER_60") {
      score += 20;
      explanations.push("elderly patient (+20)");
    }
    if (factors.recent_hospital_visit) {
      score += 25;
      explanations.push("recent hospital visit (+25)");
    }
    const distanceScore = Math.floor(factors.distance_km);
    score += distanceScore;
    if (distanceScore > 0) {
      explanations.push(`${distanceScore}km distance (+${distanceScore})`);
    }
    const explanation = explanations.length > 0 ? `High urgency: ${explanations.join(", ")}` : "Standard urgency";
    return { score, explanation };
  }
  static sortRequests(requests) {
    return requests.sort((a, b) => {
      if (b.urgency_score !== a.urgency_score) {
        return b.urgency_score - a.urgency_score;
      }
      return 0;
    });
  }
};

// server/routes/patients.ts
var router2 = Router2();
var patientRequests = [];
router2.post("/request", async (req, res) => {
  try {
    const { age_group, recent_hospital_visit, location, clinic_location } = req.body;
    const distanceKm = calculateDistance(
      location.lat,
      location.lng,
      clinic_location.lat,
      clinic_location.lng
    );
    const factors = {
      age_group,
      recent_hospital_visit,
      distance_km: distanceKm
    };
    const { score, explanation } = UrgencyEngine.calculateScore(factors);
    const patientRequest = {
      patient_id: `P-${Math.floor(1e4 + Math.random() * 9e4)}`,
      age_group,
      recent_hospital_visit,
      location,
      urgency_score: score,
      matched_inhaler_id: null,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    patientRequests.push(patientRequest);
    const sortedRequests = UrgencyEngine.sortRequests([...patientRequests]);
    res.status(201).json({
      success: true,
      patient_request: patientRequest,
      urgency_explanation: explanation,
      queue_position: sortedRequests.findIndex((req2) => req2.patient_id === patientRequest.patient_id) + 1,
      total_requests: sortedRequests.length
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Request processing failed" });
  }
});
router2.get("/queue", async (req, res) => {
  try {
    const sortedRequests = UrgencyEngine.sortRequests([...patientRequests]);
    res.json({
      success: true,
      requests: sortedRequests,
      total_count: sortedRequests.length
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Failed to retrieve queue" });
  }
});
router2.post("/match/:patientId/:inhalerId", async (req, res) => {
  try {
    const { patientId, inhalerId } = req.params;
    const patientRequest = patientRequests.find((req2) => req2.patient_id === patientId);
    if (!patientRequest) {
      return res.status(404).json({ success: false, error: "Patient request not found" });
    }
    if (patientRequest.matched_inhaler_id) {
      return res.status(400).json({ success: false, error: "Patient already matched" });
    }
    patientRequest.matched_inhaler_id = inhalerId;
    patientRequest.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    res.json({
      success: true,
      match: {
        patient_id: patientRequest.patient_id,
        inhaler_id: inhalerId,
        urgency_score: patientRequest.urgency_score
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: "Matching failed" });
  }
});
function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}
function deg2rad(deg) {
  return deg * (Math.PI / 180);
}
var patients_default = router2;

// server/index.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
async function startServer() {
  const app = express();
  const server = createServer(app);
  app.use(cors({
    origin: "*",
    // Allow all origins in development
    credentials: false,
    // Set to false to avoid issues
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Accept"]
  }));
  app.use(express.json({
    limit: "10mb",
    type: "application/json"
  }));
  app.use(express.urlencoded({
    extended: true,
    limit: "10mb",
    type: "application/x-www-form-urlencoded"
  }));
  const staticPath = process.env.NODE_ENV === "production" ? path.resolve(__dirname, "public") : path.resolve(__dirname, "..", "dist", "public");
  app.use(express.static(staticPath));
  app.use("/api/inhalers", inhalers_default);
  app.use("/api/patients", patients_default);
  app.get("/api/health", (req, res) => {
    res.json({
      status: "healthy",
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      database: mongoose.connection.readyState === 1 ? "connected" : "disconnected"
    });
  });
  app.post("/api/sync", async (req, res) => {
    try {
      const { type, data } = req.body;
      switch (type) {
        case "SCAN":
          res.json({ success: true, message: "Scan event synced" });
          break;
        case "UPDATE":
          res.json({ success: true, message: "Update event synced" });
          break;
        default:
          res.status(400).json({ success: false, error: "Unknown sync event type" });
      }
    } catch (error) {
      res.status(500).json({ success: false, error: "Sync failed" });
    }
  });
  app.get("*", (_req, res) => {
    res.sendFile(path.join(staticPath, "index.html"));
  });
  const connectDB = async () => {
    try {
      const mongoURI = process.env.MONGODB_URI || "mongodb://localhost:27017/vix";
      await mongoose.connect(mongoURI);
      console.log("Database connected successfully");
    } catch (error) {
      console.error("Database connection error:", error);
    }
  };
  const port = process.env.PORT || 3e3;
  await connectDB();
  server.listen(port, () => {
    console.log(`\u{1F680} VIX Server running on http://localhost:${port}/`);
    console.log(`\u{1F4CA} Health check: http://localhost:${port}/api/health`);
    console.log(`\u{1F3E5} API Documentation:`);
    console.log(`   POST /api/inhalers/donate - Register new inhaler donation`);
    console.log(`   POST /api/inhalers/verify/:id - Clinic verification`);
    console.log(`   POST /api/inhalers/scan - QR code scanning and validation`);
    console.log(`   POST /api/patients/request - Patient request with urgency scoring`);
    console.log(`   GET /api/patients/queue - Get sorted patient queue`);
  });
}
startServer().catch(console.error);
