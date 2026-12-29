import express from "express";
import helmet from "helmet";
import multer from "multer";
import { createClient } from "@supabase/supabase-js";
import path from "node:path";
import fs from "node:fs";
import AdmZip from "adm-zip";
import { fileURLToPath } from "node:url";

const app = express();
const PORT = process.env.PORT || 3000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const supabaseUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
const supabase = supabaseUrl && serviceKey ? createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } }) : null;
const publicSupabase = supabaseUrl && publicKey ? createClient(supabaseUrl, publicKey, { auth: { persistSession: false } }) : null;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 }, fileFilter: (_req, file, cb) => cb(null, /^image\/(png|jpeg|webp)$/.test(file.mimetype)) });

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" }, contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));
const productArchive = path.join(__dirname, "product-photos.zip");
if (fs.existsSync(productArchive)) {
  fs.mkdirSync(path.join(__dirname, "public", "products"), { recursive: true });
  new AdmZip(productArchive).extractAllTo(path.join(__dirname, "public"), true);
}

app.get("/healthz", (_req, res) => res.json({ ok: true, app: "Fashion Store" }));
app.get("/api/config", (_req, res) => res.json({ qrImageUrl: process.env.PAYMENT_QR_IMAGE_URL || "", upiId: process.env.PAYMENT_UPI_ID || "", configured: Boolean(process.env.PAYMENT_QR_IMAGE_URL || process.env.PAYMENT_UPI_ID) }));
app.get("/api/payment-qr", async (_req, res) => {
  const upiId = process.env.PAYMENT_UPI_ID;
  if (!upiId) return res.status(503).send("UPI ID is not configured.");
  try {
    const QRCode = (await import("qrcode")).default;
    const svg = await QRCode.toString(`upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(process.env.PAYMENT_PAYEE_NAME || "Rajat Sharma")}&cu=INR`, { type: "svg", margin: 2, width: 280 });
    res.type("image/svg+xml").send(svg);
  } catch { res.status(500).send("Could not generate payment QR."); }
});

function requireDb(res) {
  if (!supabase) { res.status(503).json({ error: "Store database is not connected yet." }); return false; }
  return true;
}
function requireAdmin(req, res, next) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return res.status(503).json({ error: "Admin password is not configured." });
  const username = process.env.ADMIN_USERNAME || "owner";
  if (req.get("x-admin-username") !== username || req.get("x-admin-password") !== expected) return res.status(401).json({ error: "Admin login required." });
  next();
}

app.post("/api/visit", async (req, res) => {
  if (!requireDb(res)) return;
  const referral = String(req.body?.referral_code || "direct").replace(/[^a-zA-Z0-9_-]/g, "").slice(0,40) || "direct";
  const { error } = await supabase.from("site_visits").insert({ referral_code: referral });
  if (error) return res.status(500).json({ error: "Could not record visit." });
  res.status(201).json({ ok: true });
});

app.get("/api/products", async (_req, res) => {
  if (!publicSupabase) { res.status(503).json({ error: "Store database is not connected yet." }); return; }
  const { data, error } = await publicSupabase.from("products").select("id,name,category,price,image_url,description,sizes,in_stock").eq("in_stock", true).order("created_at", { ascending: false });
  if (error) return res.status(500).json({ error: "Could not load products." });
  res.json(data || []);
});

app.post("/api/orders", upload.single("payment_screenshot"), async (req, res) => {
  if (!requireDb(res)) return;
  const { customer_name, phone, address, items, total, payment_reference, referral_code } = req.body;
  if (!customer_name || !phone || !address || !req.file) return res.status(400).json({ error: "Name, phone, address and payment screenshot are required." });
  let parsed;
  try { parsed = JSON.parse(items || "[]"); } catch { return res.status(400).json({ error: "Invalid cart items." }); }
  if (!Array.isArray(parsed) || !parsed.length || parsed.length > 30) return res.status(400).json({ error: "Your cart is empty or invalid." });
  const safeItems = parsed.map(x => ({ product_id: String(x.id || ""), name: String(x.name || "").slice(0,100), price: Number(x.price), quantity: Math.max(1, Math.min(10, Number(x.quantity) || 1)) }));
  if (safeItems.some(x => !x.name || !Number.isFinite(x.price) || x.price < 1 || x.price > 999)) return res.status(400).json({ error: "Only products priced below ₹1,000 are accepted." });
  const calculated = safeItems.reduce((sum, x) => sum + x.price * x.quantity, 0);
  if (Math.abs(calculated - Number(total)) > 0.01) return res.status(400).json({ error: "Order total mismatch." });
  const objectPath = "payments/" + Date.now() + "-" + Math.random().toString(36).slice(2) + path.extname(req.file.originalname).toLowerCase();
  const { error: uploadError } = await supabase.storage.from("payment-proofs").upload(objectPath, req.file.buffer, { contentType: req.file.mimetype, upsert: false });
  if (uploadError) return res.status(500).json({ error: "Could not save payment screenshot." });
  const { data, error } = await supabase.from("orders").insert({ customer_name: customer_name.slice(0,100), phone: phone.slice(0,20), address: address.slice(0,1000), items: safeItems, total: calculated, payment_reference: String(payment_reference || "").slice(0,100), screenshot_path: objectPath, status: "pending", referral_code: String(referral_code || "direct").replace(/[^a-zA-Z0-9_-]/g, "").slice(0,40) || "direct" }).select("id,status").single();
  if (error) return res.status(500).json({ error: "Order could not be placed." });
  res.status(201).json({ message: "Order submitted. Admin will verify your payment.", order: data });
});

app.post("/api/admin/login", (req, res) => {
  const expected = process.env.ADMIN_PASSWORD;
  const username = process.env.ADMIN_USERNAME || "owner";
  if (!expected) return res.status(503).json({ error: "Admin password is not configured in Render." });
  if (req.body?.username !== username || req.body?.password !== expected) return res.status(401).json({ error: "Incorrect username or password." });
  res.json({ ok: true });
});
app.get("/api/admin/stats", requireAdmin, async (_req, res) => {
  if (!requireDb(res)) return;
  const [{ data: visits, error: visitError }, { data: orders, error: orderError }] = await Promise.all([
    supabase.from("site_visits").select("referral_code,created_at"),
    supabase.from("orders").select("id,total,status,referral_code,customer_name,phone,created_at")
  ]);
  if (visitError || orderError) return res.status(500).json({ error: "Could not load dashboard stats." });
  const rows = orders || [];
  const customerVisits = (visits || []).filter(v => v.referral_code === "customer").length;
  const customerOrders = rows.filter(o => o.referral_code === "customer");
  res.json({ totalVisits: (visits || []).length, customerVisits, totalOrders: rows.length, customerOrders: customerOrders.length, pending: rows.filter(o => o.status === "pending").length, approved: rows.filter(o => o.status === "approved").length, rejected: rows.filter(o => o.status === "rejected").length, sales: rows.filter(o => o.status === "approved").reduce((s,o)=>s+Number(o.total||0),0), customerSales: customerOrders.filter(o=>o.status === "approved").reduce((s,o)=>s+Number(o.total||0),0), orders: rows.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)).slice(0,100) });
});
app.get("/api/admin/orders", requireAdmin, async (_req, res) => {
  if (!requireDb(res)) return;
  const { data, error } = await supabase.from("orders").select("*").order("created_at", { ascending: false }).limit(100);
  if (error) return res.status(500).json({ error: "Could not load orders." });
  const rows = await Promise.all((data || []).map(async order => {
    const { data: signed } = await supabase.storage.from("payment-proofs").createSignedUrl(order.screenshot_path, 300);
    return { ...order, screenshot_url: signed?.signedUrl || "" };
  }));
  res.json(rows);
});
app.patch("/api/admin/orders/:id", requireAdmin, async (req, res) => {
  if (!requireDb(res)) return;
  const status = req.body.status;
  if (!["approved", "rejected"].includes(status)) return res.status(400).json({ error: "Invalid status." });
  const { data, error } = await supabase.from("orders").update({ status }).eq("id", req.params.id).select("id,status").single();
  if (error) return res.status(500).json({ error: "Could not update order." });
  res.json(data);
});
app.post("/api/admin/products", requireAdmin, async (req, res) => {
  if (!requireDb(res)) return;
  const { name, category, price, image_url, description, sizes } = req.body;
  if (!name || !category || !Number.isFinite(Number(price)) || Number(price) < 1 || Number(price) > 999) return res.status(400).json({ error: "Product price must be between ₹1 and ₹999." });
  const { data, error } = await supabase.from("products").insert({ name, category, price: Number(price), image_url: image_url || "", description: description || "", sizes: sizes || [], in_stock: true }).select().single();
  if (error) return res.status(500).json({ error: "Could not add product." });
  res.status(201).json(data);
});

app.get("/customer", (_req, res) => res.redirect(302, "/?ref=customer"));
app.get("/admin", (_req, res) => res.sendFile(path.join(__dirname, "public", "admin.html")));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.listen(PORT, () => console.log("Fashion Store running on port " + PORT));