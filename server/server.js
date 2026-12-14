const express = require('express');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const compression = require('compression');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const ipBanMiddleware = require('./middleware/ipBanMiddleware');

// Load env variables
dotenv.config();

const app = express();
// Trust first reverse proxy (Render/Cloudflare) so rate limiters and IPs use X-Forwarded-For accurately
app.set('trust proxy', 1);
// CORS configuration shared by Express and Socket.IO (including Capacitor mobile app origins)
const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost',
  'https://localhost',
  'capacitor://localhost',
  'http://192.168.55.1:3000',
  'https://chatbot-ai-client.onrender.com',
  'https://chatter-ai-kozu.onrender.com',
  'https://chatter-ai-jps9.onrender.com',  // New production frontend URL
  /^http:\/\/192\.168\.\d+\.\d+:3000$/
];

const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST'],
    credentials: true
  },
  transports: ['websocket', 'polling'],
  pingInterval: 15000,
  pingTimeout: 10000
});

// ========================
// SECURITY MIDDLEWARE
// ========================

// Helmet - Sets various HTTP security headers
app.use(helmet({
  crossOriginResourcePolicy: false,
  crossOriginOpenerPolicy: false,
}));

// Body parser with strict size limits (prevent payload bombs)
app.use(express.json({ limit: '1mb' }));

// Compression (skip buffering SSE push stream so real-time calls and DMs flush immediately)
app.use(compression({
  filter: (req, res) => {
    if (req.path === '/api/push/stream' || req.headers.accept === 'text/event-stream') {
      return false;
    }
    return compression.filter(req, res);
  }
}));

// Global rate limiter - 200 requests per 15 minutes per IP (skip persistent push stream reconnects)
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    const url = req.originalUrl || '';
    return url.startsWith('/api/push/stream') || url.startsWith('/api/health');
  },
  message: { error: 'Too many requests, please slow down.' }
});
app.use(globalLimiter);

// IP Ban Middleware - Check if IP is banned
app.use(ipBanMiddleware);

// Strict rate limiter for auth routes - 10 attempts per 15 minutes
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Too many login/register attempts. Please try again after 15 minutes.' }
});

// Strict rate limiter for bot API - 30 requests per minute per IP
const botLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { error: 'Too many bot requests. Please wait a moment before trying again.' }
});

// Express CORS configuration (uses shared allowedOrigins above)
app.use(cors({
  origin: function(origin, callback) {
    // Allow requests with no origin (like mobile apps or server-to-server requests)
    if (!origin) return callback(null, true);
    
    if (allowedOrigins.some(o => o instanceof RegExp ? o.test(origin) : o === origin)) {
      callback(null, true);
    } else {
      console.log('❌ CORS rejected origin:', origin);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true
}));

// Make io accessible to routes
app.set('io', io);

// --- ROUTES ---
app.get('/', (req, res) => {
  res.send('ChatterAI API is running...');
});

app.get('/api/health', (req, res) => {
  res.status(200).json({
    ok: true,
    status: 'awake',
    uptimeSec: Math.round(process.uptime())
  });
});

// Authentication Routes (rate limited - 10 per 15min)
app.use('/api/auth', authLimiter, require('./routes/auth'));

// Room Routes
app.use('/api/rooms', require('./routes/rooms'));

// Friends & 1v1 DM Routes
app.use('/api/friends', require('./routes/friends'));

// Call Recording & Pending Call Routes
app.use('/api/calls', require('./routes/calls'));

// Background Native Push SSE Stream
app.use('/api/push', require('./routes/push'));

// Message Routes
app.use('/api/messages', require('./routes/messages'));

// Reactions Routes
app.use('/api/messages', require('./routes/reactions'));

// Bot Routes (rate limited - 30 per minute)
app.use('/api/bot', botLimiter, require('./routes/bot'));

// Admin Routes
app.use('/api/admin', require('./routes/admin'));

// Profile Routes
app.use('/api/profile', require('./routes/profile'));

// Bot Learning Routes
app.use('/api/bot-learning', require('./routes/botLearning'));

// --- SOCKET.IO CONNECTION ---
const socketHandler = require('./socket/socketHandler');
socketHandler(io);

// --- DATABASE CONNECTION ---
const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGO_URI, {
      maxPoolSize: 20,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 5000
    });
    console.log(`✅ MongoDB Connected: ${conn.connection.host}`);

    const userModel = require('./models/User');
    const Room = require('./models/Room');
    const { backfillMissingUniqueIds } = require('./utils/userUniqueId');

    // Clear stale live presence left behind by previous shutdowns before sockets accept joins
    try {
      await Promise.all([
        Room.updateMany({ 'users.0': { $exists: true } }, { $set: { users: [] } }),
        userModel.updateMany({ isOnline: true }, { $set: { isOnline: false, lastSeen: new Date() } })
      ]);
      console.log('🧹 Cleared stale room/user live presence on startup');
    } catch (cleanupErr) {
      console.log('ℹ️ Presence cleanup note:', cleanupErr.message);
    }

    return { userModel, backfillMissingUniqueIds };
  } catch (error) {
    console.error(`❌ Error: ${error.message}`);
    process.exit(1);
  }
};

const runPostStartupMaintenance = ({ userModel, backfillMissingUniqueIds }) => {
  backfillMissingUniqueIds(userModel)
    .then((count) => {
      if (count > 0) console.log(`🆔 Backfilled unique IDs for ${count} existing user(s)`);
    })
    .catch((err) => {
      console.log('ℹ️ Unique ID backfill note:', err.message);
    });

  // Legacy one-time googleId unique index cleanup without delaying HTTP port bind
  userModel.collection
    .getIndexes()
    .then(async (indexes) => {
      if (indexes && indexes['googleId_1']) {
        await userModel.collection.dropIndex('googleId_1');
        console.log('✅ Dropped old googleId_1 index');
      }
    })
    .catch((err) => {
      console.log('ℹ️ Index operation note:', err.message);
    });
};

// --- START SERVER ---
const PORT = process.env.PORT || 5000;

connectDB().then((maintenanceCtx) => {
  server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    if (maintenanceCtx) {
      runPostStartupMaintenance(maintenanceCtx);
    }
  });
});
