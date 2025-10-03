// server.js — Skill Universe backend (Express + MongoDB + scraper)
require('dotenv').config();
const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const mongoose = require('mongoose');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const path = require('path');
const { URL } = require('url');

const app = express();

/* ----------------- Basic middleware ----------------- */
// security headers
app.use(helmet());

// CORS: restrict in production to your domain
const allowedOrigin = process.env.CORS_ORIGIN || '*';
app.use(cors({
  origin: allowedOrigin,
}));

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// rate limiter — protect admin endpoint and public API
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 100, // limit each IP to 100 requests per windowMs
  standardHeaders: true,
  legacyHeaders: false
});
app.use('/api/', apiLimiter);

/* ----------------- MongoDB connect ----------------- */
const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) {
  console.error('MONGODB_URI not set in .env');
  process.exit(1);
}
mongoose.connect(MONGODB_URI, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(()=> console.log('✅ MongoDB connected'))
  .catch(err => {
    console.error('MongoDB connection error:', err);
    process.exit(1);
  });

/* ----------------- Product Schema ----------------- */
const productSchema = new mongoose.Schema({
  title: String,
  description: String,
  image: String,
  price: String,
  affiliateLink: String,
  source: String,
  fetchedAt: { type: Date, default: Date.now },
  meta: Object
}, { timestamps: true });

const Product = mongoose.model('Product', productSchema);

/* ----------------- Helper: fetch metadata (OG tags + price attempts) ----------------- */
async function fetchMetadata(url) {
  try {
    // Basic validation
    const parsed = new URL(url);
    // fetch page HTML (timeout + UA)
    const res = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (SkillUniverseBot/1.0)',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      timeout: 15000
    });
    const $ = cheerio.load(res.data);

    const ogTitle = $('meta[property="og:title"]').attr('content') || $('title').text() || '';
    const ogDesc = $('meta[property="og:description"]').attr('content') || $('meta[name="description"]').attr('content') || '';
    const ogImage = $('meta[property="og:image"]').attr('content') || $('link[rel="image_src"]').attr('href') || '';

    // try multiple selectors for price (best-effort)
    const priceSelectors = [
      '[itemprop=price]', '#priceblock_ourprice', '#priceblock_dealprice', '.a-price .a-offscreen',
      '.price', '[data-price]', '[data-asin-price]', '.offer-price', '.price--amount'
    ];
    let price = '';
    for (const sel of priceSelectors) {
      const el = $(sel).first();
      if (el && el.text()) {
        const txt = el.text().trim();
        if (/[0-9]/.test(txt)) { price = txt; break; }
      }
    }
    // meta price fallback
    const metaPrice = $('meta[property="product:price:amount"]').attr('content') || $('meta[name="price"]').attr('content') || '';
    if (!price && metaPrice) price = metaPrice;

    return {
      title: ogTitle.trim(),
      description: ogDesc.trim(),
      image: ogImage,
      price: price.trim(),
      rawHTMLSample: res.data.slice(0, 1500) // small snippet for debugging (optional)
    };
  } catch (err) {
    console.warn('fetchMetadata error:', err.message || err);
    return { title: '', description: '', image: '', price: '' };
  }
}

/* ----------------- Admin endpoint (add product by affiliate URL) ----------------- */
// Simple admin key protection via header x-admin-key
const ADMIN_KEY = process.env.ADMIN_KEY || '';
if (!ADMIN_KEY) {
  console.error('ADMIN_KEY not set in .env — set a strong secret');
  // do not exit; but admin endpoint will reject
}

app.post('/api/admin/add-product', async (req, res) => {
  try {
    const key = req.headers['x-admin-key'];
    if (!key || key !== ADMIN_KEY) return res.status(401).json({ error: 'Unauthorized' });

    const { affiliateUrl } = req.body;
    if (!affiliateUrl) return res.status(400).json({ error: 'affiliateUrl is required' });

    // Basic sanitize: ensure protocol present
    let normalizedUrl = affiliateUrl;
    if (!/^https?:\/\//i.test(normalizedUrl)) normalizedUrl = 'https://' + normalizedUrl;

    // Fetch metadata
    const meta = await fetchMetadata(normalizedUrl);

    // Save product to DB
    const product = new Product({
      title: meta.title || normalizedUrl,
      description: meta.description || '',
      image: meta.image || '',
      price: meta.price || '',
      affiliateLink: normalizedUrl,
      source: new URL(normalizedUrl).hostname,
      meta
    });
    await product.save();
    return res.json({ success: true, product });
  } catch (err) {
    console.error('/api/admin/add-product error:', err);
    return res.status(500).json({ error: 'Server error', detail: err.message });
  }
});

/* ----------------- Public API to list products ----------------- */
app.get('/api/products', async (req, res) => {
  try {
    const items = await Product.find().sort({ createdAt: -1 }).limit(500).lean();
    res.json(items);
  } catch (err) {
    console.error('/api/products error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

/* ----------------- Optional: delete product (admin only) ----------------- */
app.delete('/api/admin/product/:id', async (req, res) => {
  try {
    const key = req.headers['x-admin-key'];
    if (!key || key !== ADMIN_KEY) return res.status(401).json({ error: 'Unauthorized' });
    const id = req.params.id;
    await Product.findByIdAndDelete(id);
    res.json({ success: true });
  } catch (err) {
    console.error('delete error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

/* ----------------- Serve static admin UI from public/ ----------------- */
app.use(express.static(path.join(__dirname, 'public')));

/* ----------------- Health / root ----------------- */
app.get('/', (req, res) => {
  res.send('🚀 Skill Universe Backend Running Successfully! Visit /api/products or /admin.html');
});

/* ----------------- Start server ----------------- */
const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`✅ Server started on http://localhost:${PORT}`);
});
