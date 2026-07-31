const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env.local') });
const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const cron = require('node-cron');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { prisma } = require('./prisma');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const {
  processDailyInvestmentEarnings,
} = require('./services/investmentEarnings');
const {
  buildPortfolioPlan,
  purchaseInvestment,
  reinvestInvestment,
} = require('./services/investmentPurchaseService');

const app = express();
const port = process.env.PORT || 4000;
const rawEmailUser = (process.env.EMAIL_USER || process.env.SMTP_USER || process.env.ADMIN_EMAIL || '').trim();
const rawEmailPass = (process.env.EMAIL_PASS || process.env.SMTP_PASS || process.env.APP_PASSWORD || '').replace(/\s+/g, '').trim();
const EMAIL_USER = rawEmailUser;
const EMAIL_PASS = rawEmailPass;
const EMAIL_FROM = (process.env.EMAIL_FROM || EMAIL_USER).trim();

if (process.env.EMAIL_PASS && rawEmailPass !== process.env.EMAIL_PASS) {
  console.warn('EMAIL_PASS contained whitespace and was normalized for SMTP auth.');
}

const OTP_EXPIRY_MINUTES = 5;
const OTP_RESEND_DELAY_SECONDS = 60;
const OTP_MAX_VERIFY_ATTEMPTS = 5;
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@upward.com').trim();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || ADMIN_EMAIL).split(',').map((s) => s.trim().toLowerCase());

if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) {
  console.warn('WARNING: ADMIN_EMAIL and ADMIN_PASSWORD are not fully configured. Using defaults for the admin portal.');
}

app.use(cors({ origin: true, credentials: true }));
app.use(bodyParser.json());
app.use('/admin', express.static(path.join(__dirname, 'admin')));
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin', 'index.html'));
});
app.get('/admin/*', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin', 'index.html'));
});

function createToken() {
  return crypto.randomBytes(32).toString('hex');
}

function createId() {
  return crypto.randomBytes(16).toString('hex');
}

async function generateUniqueReferralCode(username) {
  const cleanedName = username.trim().split(/\s+/)[1] || username.trim().split(/\s+/)[0] || 'USER';
  const base = cleanedName.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10) || 'USER';
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = `${base}${Math.floor(1000 + Math.random() * 9000)}`;
    const existing = await prisma.user.findUnique({ where: { referralCode: code } });
    if (!existing) {
      return code;
    }
  }
  return `${base}${Math.floor(100000 + Math.random() * 900000)}`;
}

function generateOTP() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

async function canSendOTP(email, purpose = 'signup') {
  const lastOtp = await prisma.oTP.findFirst({
    where: { email, purpose },
    orderBy: { createdAt: 'desc' },
  });

  if (!lastOtp) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  const ageSeconds = Math.floor((Date.now() - new Date(lastOtp.createdAt).getTime()) / 1000);
  if (ageSeconds < OTP_RESEND_DELAY_SECONDS) {
    return {
      allowed: false,
      retryAfterSeconds: OTP_RESEND_DELAY_SECONDS - ageSeconds,
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

async function createOtpRecord(email, purpose = 'signup') {
  const otp = generateOTP();
  const hashedOtp = await bcrypt.hash(otp, 10);

  await prisma.oTP.deleteMany({ where: { email, purpose } });
  await prisma.oTP.create({
    data: {
      id: createId(),
      email,
      otp: hashedOtp,
      purpose,
      attempts: 0,
      verified: false,
      expiresAt: new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000),
    },
  });

  return otp;
}

async function sendEmailOTP(email, purpose = 'signup') {
  const otp = await createOtpRecord(email, purpose);
  const emailConfigured = Boolean(EMAIL_USER && EMAIL_PASS);
  const subject = purpose === 'password_reset' ? 'Your password reset code' : 'Your signup verification code';
  const actionText = purpose === 'password_reset' ? 'password reset' : 'signup verification';

  if (!emailConfigured) {
    console.log(`[${purpose}-otp] Email sender is not configured. OTP for ${email}: ${otp}`);
    throw new Error('Email sender is not configured. Set EMAIL_USER and EMAIL_PASS to send OTP via admin mail.');
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: EMAIL_USER,
      pass: EMAIL_PASS,
    },
  });

  const mailOptions = {
    from: EMAIL_FROM,
    to: email,
    subject,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #7c3aed;">Upward Investments</h2>
        <p>Hello,</p>
        <p>Your ${actionText} code is:</p>
        <div style="background-color: #f3f4f6; padding: 20px; text-align: center; margin: 20px 0;">
          <span style="font-size: 28px; font-weight: bold; color: #7c3aed; letter-spacing: 4px;">${otp}</span>
        </div>
        <p>This code expires in ${OTP_EXPIRY_MINUTES} minutes.</p>
        <p>If you did not request this code, please ignore this email.</p>
        <br />
        <p>Best regards,<br />Upward Investments Team</p>
      </div>
    `,
  };

  try {
    await transporter.sendMail(mailOptions);
    console.log(`✅ OTP email sent to ${email}`);
    return otp;
  } catch (error) {
    console.error('❌ Error sending OTP email:', error);
    await prisma.oTP.deleteMany({ where: { email, purpose } });
    throw new Error('Failed to send OTP email');
  }
}

async function verifyOTP(email, otp, purpose = 'signup') {
  const otpRecord = await prisma.oTP.findFirst({
    where: {
      email,
      purpose,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!otpRecord) {
    return false;
  }

  const isValid = await bcrypt.compare(otp, otpRecord.otp);
  if (!isValid) {
    const attempts = (otpRecord.attempts ?? 0) + 1;
    if (attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
      await prisma.oTP.delete({ where: { id: otpRecord.id } });
    } else {
      await prisma.oTP.update({ where: { id: otpRecord.id }, data: { attempts } });
    }
    return false;
  }

  await prisma.oTP.update({ where: { id: otpRecord.id }, data: { verified: true } });
  return true;
}


async function canClaimWeeklyEarnings(userId) {
  const now = new Date();
  const weekStart = getWeekStart(now);
  const weekEnd = getWeekEnd(now);

  const claimedThisWeek = await prisma.investmentEarning.findFirst({
    where: {
      status: 'claimed',
      claimedAt: {
        gte: weekStart,
        lt: weekEnd,
      },
      transaction: {
        userId,
      },
    },
  });

  if (claimedThisWeek) {
    return { canClaim: false, reason: 'already_claimed' };
  }

  const completedEarningsThisWeek = await prisma.investmentEarning.count({
    where: {
      status: 'unclaimed',
      creditedAt: {
        gte: weekStart,
        lt: weekEnd,
      },
      transaction: {
        userId,
      },
    },
  });

  if (completedEarningsThisWeek < 5) {
    return { canClaim: false, reason: 'wait_for_5_days' };
  }

  return { canClaim: true };
}

async function getWeeklyEarningsData(userId) {
  const now = new Date();
  const weekStart = getWeekStart(now);
  const weekEnd = getWeekEnd(now);

  const unclaimed = await prisma.investmentEarning.findMany({
    where: {
      status: 'unclaimed',
      creditedAt: {
        gte: weekStart,
        lt: weekEnd,
      },
      transaction: {
        userId,
      },
    },
  });

  const claimedThisWeek = await prisma.investmentEarning.findFirst({
    where: {
      status: 'claimed',
      claimedAt: {
        gte: weekStart,
        lt: weekEnd,
      },
      transaction: {
        userId,
      },
    },
  });

  const totalUnclaimed = Number(unclaimed.reduce((sum, record) => sum + Number(record.amount), 0).toFixed(2));
  const completedTradingDays = await prisma.investmentEarning.count({
    where: {
      creditedAt: {
        gte: weekStart,
        lt: weekEnd,
      },
      transaction: {
        userId,
      },
    },
  });

  return {
    totalUnclaimed,
    completedTradingDays,
    claimAllowed: !claimedThisWeek && completedTradingDays >= 5 && totalUnclaimed > 0,
    alreadyClaimed: Boolean(claimedThisWeek),
    weekStart: weekStart.toISOString(),
    weekEnd: weekEnd.toISOString(),
  };
}

function toIndiaMidnight(date) {
  const dt = new Date(date);
  const indiaDate = dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return new Date(`${indiaDate}T00:00:00+05:30`);
}

function getIndiaWeekday(date) {
  return new Date(date).toLocaleString('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' });
}

function getWeekStart(date) {
  const indiaMidnight = toIndiaMidnight(date);
  const weekday = getIndiaWeekday(indiaMidnight);
  const weekdayIndex = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 0,
  }[weekday] ?? 1;

  const start = new Date(indiaMidnight);
  const diff = weekdayIndex === 0 ? -6 : 1 - weekdayIndex;
  start.setDate(start.getDate() + diff);
  return toIndiaMidnight(start);
}

function getWeekEnd(date) {
  const start = getWeekStart(date);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  return toIndiaMidnight(end);
}

function getAuthToken(req) {
  const bearer = req.headers.authorization?.toString();
  if (bearer?.startsWith('Bearer ')) {
    return bearer.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie?.toString();
  if (cookieHeader) {
    const match = cookieHeader.match(/(?:^|; )session=([^;]+)/);
    if (match) return match[1];
  }
  return null;
}

async function getSessionFromRequest(req) {
  const token = getAuthToken(req);
  if (!token) return null;
  const session = await prisma.session.findUnique({ where: { token } });
  if (!session || session.expiresAt < new Date()) return null;
  return session;
}

async function getAdminSessionFromRequest(req) {
  const session = await getSessionFromRequest(req);
  if (!session) return null;
  const email = (session.email || '').toString().toLowerCase();
  if (!email || !ADMIN_EMAILS.includes(email)) return null;
  return session;
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Admin session verification for admin UI
app.get('/api/admin/verify-session', async (req, res) => {
  const session = await getAdminSessionFromRequest(req);
  if (!session) return res.status(401).json({ authenticated: false });
  return res.json({ authenticated: true, email: session.email || null });
});

// Admin: add balance (credit user)
app.post('/api/admin/add-balance', async (req, res) => {
  const session = await getAdminSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  const { userId, website = 'default', amount, reason } = req.body || {};
  if (!amount || Number(amount) <= 0) {
    return res.status(400).json({ error: 'Amount must be greater than zero' });
  }

  let user = null;
  if (userId) {
    user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      // try by email/username
      user = await prisma.user.findFirst({ where: { OR: [{ email: userId }, { username: userId }] } });
    }
  }

  if (!user) return res.status(404).json({ error: 'User not found' });

  const updatedUser = await prisma.user.update({ where: { id: user.id }, data: { balance: { increment: Number(amount) } } });

  await prisma.transaction.create({
    data: {
      id: createId(),
      type: 'deposit',
      amount: Number(amount),
      status: 'completed',
      paymentMethod: 'admin_credit',
      description: reason || 'Admin credited balance',
      transactionId: `ADMIN-CREDIT-${Date.now()}`,
      userId: updatedUser.id,
    },
  });

  res.json({ message: 'Balance updated', user: { id: updatedUser.id, balance: updatedUser.balance } });
});

// Admin: get deposit settings
app.get('/api/admin/deposit-settings', async (req, res) => {
  const session = await getAdminSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  const settings = await prisma.depositSetting.findFirst({ orderBy: { updatedAt: 'desc' } });
  res.json({ settings: settings || {} });
});

// Prepare uploads directory for admin QR images
const adminUploadsDir = path.join(__dirname, 'admin', 'uploads');
try { require('fs').mkdirSync(adminUploadsDir, { recursive: true }); } catch (e) { /* ignore */ }

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, adminUploadsDir),
  filename: (req, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, '_');
    cb(null, `${Date.now()}_${safe}`);
  },
});
const upload = multer({ storage });

// Admin: update deposit settings (supports JSON and multipart/form-data with `qrFile`)
app.post('/api/admin/deposit-settings', upload.single('qrFile'), async (req, res) => {
  const session = await getAdminSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  // Build payload from either JSON body or multipart form
  const payload = req.body || {};
  if (req.file) {
    // expose path as a URL served by static admin assets
    payload.qrCodePath = `/admin/uploads/${req.file.filename}`;
  }

  try {
    const now = new Date();
    const upsert = await prisma.depositSetting.upsert({
      where: { key: 'default' },
      create: {
        id: createId(),
        key: 'default',
        upiId: payload.upiId || '',
        qrCodePath: payload.qrCodePath || null,
        bankAccountHolder: payload.bankAccountHolder || '',
        bankAccountNumber: payload.bankAccountNumber || '',
        bankIfsc: payload.bankIfsc || '',
        bankName: payload.bankName || '',
        bankBranch: payload.bankBranch || '',
        instructions: payload.instructions || '',
        updatedAt: now,
        createdAt: now,
      },
      update: {
        upiId: payload.upiId || '',
        qrCodePath: payload.qrCodePath || null,
        bankAccountHolder: payload.bankAccountHolder || '',
        bankAccountNumber: payload.bankAccountNumber || '',
        bankIfsc: payload.bankIfsc || '',
        bankName: payload.bankName || '',
        bankBranch: payload.bankBranch || '',
        instructions: payload.instructions || '',
        updatedAt: now,
      },
    });

    res.json({ message: 'Settings saved', settings: upsert });
  } catch (error) {
    console.error('[admin] Failed to save deposit settings', error);
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

// Admin: list pending transactions (withdraw/deposit)
app.get('/api/admin/pending-transactions', async (req, res) => {
  const session = await getAdminSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  const transactions = await prisma.transaction.findMany({
    where: { status: { in: ['pending', 'verification_required'] } },
    orderBy: { createdAt: 'desc' },
    take: 200,
    include: { BankAccount: true, },
  });

  res.json({ transactions });
});

// Admin: verify transaction (approve/reject)
app.post('/api/admin/verify-transaction', async (req, res) => {
  const session = await getAdminSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  const { transactionId, action, notes } = req.body || {};
  if (!transactionId || !action) return res.status(400).json({ error: 'transactionId and action are required' });

  const tx = await prisma.transaction.findUnique({ where: { id: transactionId } });
  if (!tx) return res.status(404).json({ error: 'Transaction not found' });

  if (action === 'approve') {
    // mark as completed and credit/debit user accordingly
    await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'completed', verificationNotes: notes || '' } });
    if (tx.type === 'withdraw') {
      // already decremented on request; if not, handle appropriately
    } else if (tx.type === 'deposit') {
      await prisma.user.update({ where: { id: tx.userId }, data: { balance: { increment: tx.amount } } });
    }
    return res.json({ message: 'Transaction approved' });
  }

  if (action === 'reject') {
    await prisma.transaction.update({ where: { id: tx.id }, data: { status: 'rejected', verificationNotes: notes || '' } });
    // optionally refund or reverse
    return res.json({ message: 'Transaction rejected' });
  }

  res.status(400).json({ error: 'Unknown action' });
});

// Admin: download proof image for a transaction
app.get('/api/admin/download-proof', async (req, res) => {
  const session = await getAdminSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  const transactionId = req.query.transactionId && String(req.query.transactionId);
  if (!transactionId) return res.status(400).json({ error: 'transactionId is required' });

  const tx = await prisma.transaction.findUnique({ where: { id: transactionId } });
  if (!tx) return res.status(404).json({ error: 'Transaction not found' });

  if (!tx.proofUrl) return res.status(404).json({ error: 'No proof attached' });

  const proofPath = path.join(__dirname, '..', tx.proofUrl.replace(/^\//, ''));
  res.sendFile(proofPath, (err) => {
    if (err) {
      console.error('[admin] download-proof sendFile error', err);
      res.status(500).end();
    }
  });
});
app.post('/api/admin/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Admin email and password are required' });
  }

  const emailLower = (email || '').toString().toLowerCase();
  if (!ADMIN_EMAILS.includes(emailLower) || password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Invalid admin credentials' });
  }

  const token = createToken();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  await prisma.session.create({
    data: {
      id: createId(),
      email,
      token,
      userId: null,
      expiresAt,
      updatedAt: new Date(),
    },
  });

  res.json({ token });
});

app.get('/api/admin/verify', async (req, res) => {
  const session = await getAdminSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  res.json({ authenticated: true, email: session.email || null });
});

app.get('/api/admin/summary', async (req, res) => {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const userCount = await prisma.user.count();
  const pendingCount = await prisma.transaction.count({
    where: { status: { in: ['pending', 'verification_required'] } },
  });
  const totalBalanceResult = await prisma.user.aggregate({ _sum: { balance: true } });
  const totalBalance = Number(totalBalanceResult._sum.balance || 0);
  // compute total deposited and withdrawn (completed transactions only)
  const depositedAgg = await prisma.transaction.aggregate({
    _sum: { amount: true },
    where: { type: 'deposit', status: 'completed' },
  });
  const withdrawnAgg = await prisma.transaction.aggregate({
    _sum: { amount: true },
    where: { type: 'withdraw', status: 'completed' },
  });
  const totalDeposited = Number(depositedAgg._sum.amount || 0);
  const totalWithdrawn = Number(withdrawnAgg._sum.amount || 0);
  const computedWalletBalance = totalDeposited - totalWithdrawn;
  const recentPending = await prisma.transaction.findMany({
    where: { status: { in: ['pending', 'verification_required'] } },
    orderBy: { createdAt: 'desc' },
    take: 4,
    include: { user: true },
  });

  res.json({ userCount, pendingCount, totalBalance, recentPending, totalDeposited, totalWithdrawn, computedWalletBalance });
});

app.get('/api/admin/users', async (req, res) => {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const search = (req.query.search || '').toString().trim();
  const where = search
    ? {
        OR: [
          { email: { contains: search } },
          { username: { contains: search } },
        ],
      }
    : {};

  const users = await prisma.user.findMany({
    where,
    select: {
      id: true,
      username: true,
      email: true,
      phoneNumber: true,
      balance: true,
      website: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });

  res.json({ users });
});

app.get('/api/admin/transactions', async (req, res) => {
  const session = await getAdminSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  const status = (req.query.status || 'all').toString().trim().toLowerCase();
  const search = (req.query.search || '').toString().trim();

  const where = {};
  if (status && status !== 'all') {
    where.status = status;
  }
  if (search) {
    where.OR = [
      { paymentMethod: { contains: search } },
      { type: { contains: search } },
      { transactionId: { contains: search } },
      { user: { username: { contains: search } } },
      { user: { email: { contains: search } } },
    ];
  }

  const transactions = await prisma.transaction.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 300,
    include: { user: true },
  });

  res.json({ transactions });
});

app.post('/api/login', async (req, res) => {
  const { identifier, password } = req.body;
  if (!identifier || !password) {
    return res.status(400).json({ error: 'Identifier and password are required' });
  }

  const user = await prisma.user.findFirst({
    where: {
      OR: [{ email: identifier }, { phoneNumber: identifier }],
    },
  });

  if (!user) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const match = await bcrypt.compare(password, user.password);
  if (!match) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const token = createToken();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await prisma.session.create({
    data: {
      id: createId(),
      email: user.email,
      token,
      userId: user.id,
      expiresAt,
      updatedAt: new Date(),
    },
  });

  const safeUser = {
    username: user.username,
    email: user.email,
    phoneNumber: user.phoneNumber,
    balance: user.balance,
  };

  res.json({ user: safeUser, token });
});

app.post('/api/register/send-otp', async (req, res) => {
  const { email, purpose = 'signup' } = req.body || {};
  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return res.status(400).json({ error: 'Invalid email format' });
  }

  if (purpose === 'signup') {
    const existingEmail = await prisma.user.findUnique({ where: { email } });
    if (existingEmail) {
      return res.status(409).json({ error: 'Email already registered' });
    }
  } else if (purpose === 'password_reset') {
    const existingEmail = await prisma.user.findUnique({ where: { email } });
    if (!existingEmail) {
      return res.status(404).json({ error: 'Email not registered' });
    }
  }

  const rateLimit = await canSendOTP(email, purpose);
  if (!rateLimit.allowed) {
    return res.status(429).json({
      error: `Please wait ${rateLimit.retryAfterSeconds} seconds before requesting a new OTP.`,
      retryAfterSeconds: rateLimit.retryAfterSeconds,
    });
  }

  try {
    await sendEmailOTP(email, purpose);
  } catch (error) {
    console.error(`[${purpose}-otp] Failed to send email`, error);
    return res.status(500).json({ error: 'Unable to send verification email right now.' });
  }

  res.json({
    message: 'OTP sent to your email address.',
  });
});

app.post('/api/register/verify-otp', async (req, res) => {
  const { email, otp, purpose = 'signup' } = req.body || {};
  if (!email || !otp) {
    return res.status(400).json({ error: 'Email and OTP are required' });
  }

  const isValid = await verifyOTP(email, otp, purpose);
  if (!isValid) {
    return res.status(400).json({ error: 'Invalid or expired OTP' });
  }

  res.json({ message: 'OTP verified successfully' });
});

app.get('/api/referral/validate/:code', async (req, res) => {
  const referralCode = (req.params.code || '').trim().toUpperCase();
  if (!referralCode) {
    return res.status(400).json({ error: 'Referral code is required' });
  }

  const referringUser = await prisma.user.findUnique({ where: { referralCode } });
  if (!referringUser) {
    return res.status(404).json({ error: 'Referral code not found' });
  }

  res.json({ referrerName: referringUser.username, referralCode: referringUser.referralCode });
});

app.post('/api/password-reset', async (req, res) => {
  const { email, otp, password } = req.body || {};
  if (!email || !otp || !password) {
    return res.status(400).json({ error: 'Email, OTP, and new password are required' });
  }

  const isValid = await verifyOTP(email, otp, 'password_reset');
  if (!isValid) {
    return res.status(400).json({ error: 'Invalid or expired OTP' });
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const hashedPassword = await bcrypt.hash(password, 10);
  await prisma.user.update({ where: { email }, data: { password: hashedPassword } });
  await prisma.oTP.deleteMany({ where: { email, purpose: 'password_reset' } });

  res.json({ message: 'Password reset successful' });
});

app.post('/api/register', async (req, res) => {
  const { username, email, password, phoneNumber, referralCode: referredByCode } = req.body;
  if (!username || !email || !password) {
    return res.status(400).json({ error: 'Username, email, and password are required' });
  }

  const existingEmail = await prisma.user.findUnique({ where: { email } });
  if (existingEmail) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  const existingUsername = await prisma.user.findUnique({ where: { username } });
  if (existingUsername) {
    return res.status(409).json({ error: 'Username already taken' });
  }

  if (phoneNumber) {
    const existingPhone = await prisma.user.findUnique({ where: { phoneNumber } });
    if (existingPhone) {
      return res.status(409).json({ error: 'Phone number already registered' });
    }
  }

  const otpRecord = await prisma.oTP.findFirst({
    where: {
      email,
      purpose: 'signup',
      verified: true,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
  });

  if (!otpRecord) {
    return res.status(403).json({ error: 'Please verify your email OTP before creating the account' });
  }

  const hashedPassword = await bcrypt.hash(password, 10);
  const referralCode = await generateUniqueReferralCode(username);
  let referredById = null;

  if (referredByCode) {
    const referringUser = await prisma.user.findUnique({ where: { referralCode: referredByCode.trim() } });
    if (!referringUser) {
      return res.status(400).json({ error: 'Invalid referral code' });
    }
    referredById = referringUser.id;
  }

  const user = await prisma.user.create({
    data: {
      id: createId(),
      username,
      email,
      phoneNumber,
      password: hashedPassword,
      balance: 0,
      referralCode,
      referredById,
    },
  });

  await prisma.oTP.deleteMany({ where: { email, purpose: 'signup' } });

  res.json({ message: 'Registration successful', userId: user.id, referralCode });
});

app.get('/api/profile', async (req, res) => {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Missing auth token' });
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  res.json({
    user: {
      username: user.username,
      email: user.email,
      phoneNumber: user.phoneNumber,
      balance: user.balance,
      referralCode: user.referralCode,
      referralBonusEarned: user.referralBonusEarned,
      referralCount: user.referralCount,
    },
  });
});

app.get('/api/wallet/balance', async (req, res) => {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Missing auth token' });
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const transactions = await prisma.transaction.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });

  res.json({ balance: user.balance, transactions });
});

app.get('/api/wallet/deposit-settings', async (req, res) => {
  const settings = await prisma.depositSetting.findFirst({ orderBy: { updatedAt: 'desc' } });
  const baseUrl = `${req.protocol}://${req.get('host')}`;
  const payload = settings ? {
    upiId: settings.upiId,
    qrCodeUrl: settings.qrCodePath ? `${baseUrl}${settings.qrCodePath}` : null,
    bankAccountHolder: settings.bankAccountHolder,
    bankAccountNumber: settings.bankAccountNumber,
    bankIfsc: settings.bankIfsc,
    bankName: settings.bankName,
    bankBranch: settings.bankBranch,
    instructions: settings.instructions,
  } : {};
  res.json({ settings: payload });
});

app.get('/api/portfolio', async (req, res) => {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Missing auth token' });
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const transactions = await prisma.transaction.findMany({
    where: { userId: user.id, type: 'investment' },
    orderBy: { createdAt: 'desc' },
  });

  const plans = transactions.map(buildPortfolioPlan);
  const plansByKey = plans.reduce((map, plan) => {
    const key = plan.id || plan.transactionId || `${plan.planName}-${plan.durationLabel}`;
    if (!map[key]) {
      map[key] = {
        ...plan,
        quantity: 0,
        amount: 0,
        totalReturn: 0,
        totalProfit: 0,
        dailyProfit: 0,
        creditedEarnings: 0,
      };
    }

    map[key].quantity = (map[key].quantity || 0) + 1;
    map[key].amount = (map[key].amount || 0) + Number(plan.amount || 0);
    map[key].totalReturn = (map[key].totalReturn || 0) + Number(plan.totalReturn || 0);
    map[key].totalProfit = (map[key].totalProfit || 0) + Number(plan.totalProfit || 0);
    map[key].dailyProfit = (map[key].dailyProfit || 0) + Number(plan.dailyProfit || 0);
    map[key].creditedEarnings = (map[key].creditedEarnings || 0) + Number(plan.creditedEarnings || 0);

    if (plan.purchasedAt && (!map[key].purchasedAt || new Date(plan.purchasedAt) < new Date(map[key].purchasedAt))) {
      map[key].purchasedAt = plan.purchasedAt;
    }
    if (plan.expiresAt && (!map[key].expiresAt || new Date(plan.expiresAt) > new Date(map[key].expiresAt))) {
      map[key].expiresAt = plan.expiresAt;
    }

    return map;
  }, {});

  const plansWithQuantity = Object.values(plansByKey);
  const weeklyData = await getWeeklyEarningsData(user.id);

  res.json({ balance: user.balance, plans: plansWithQuantity, totalInvested: plansWithQuantity.reduce((sum, plan) => sum + plan.amount, 0), weeklyData });
});

app.post('/api/investment/claim-weekly-earnings', async (req, res) => {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Missing auth token' });
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const claimCheck = await canClaimWeeklyEarnings(user.id);
  if (!claimCheck.canClaim) {
    const message = claimCheck.reason === 'already_claimed'
      ? 'You have already claimed this week\'s earnings.'
      : 'Wait until 5 complete trading days to claim this week\'s earnings.';
    return res.status(400).json({ error: message });
  }

  const now = new Date();
  const weekStart = getWeekStart(now);
  const weekEnd = getWeekEnd(now);
  const unclaimedEarnings = await prisma.investmentEarning.findMany({
    where: {
      status: 'unclaimed',
      creditedAt: {
        gte: weekStart,
        lt: weekEnd,
      },
      transaction: {
        userId: user.id,
      },
    },
  });

  const totalAmount = Number(unclaimedEarnings.reduce((sum, record) => sum + Number(record.amount), 0).toFixed(2));
  if (!totalAmount) {
    return res.status(400).json({ error: 'No earnings available for claim this week.' });
  }

  await prisma.investmentEarning.updateMany({
    where: {
      id: { in: unclaimedEarnings.map((record) => record.id) },
    },
    data: {
      status: 'claimed',
      claimedAt: new Date(),
      updatedAt: new Date(),
    },
  });

  const updatedUser = await prisma.user.update({
    where: { id: user.id },
    data: { balance: { increment: totalAmount } },
  });

  await prisma.transaction.create({
    data: {
      id: createId(),
      type: 'deposit',
      amount: totalAmount,
      status: 'completed',
      paymentMethod: 'weekly_earnings',
      description: 'Weekly earnings claimed to wallet',
      transactionId: `CLAIM-${Date.now()}`,
      userId: user.id,
    },
  });

  res.json({ message: 'Weekly earnings claimed successfully.', balance: updatedUser.balance, claimedAmount: totalAmount });
});

app.post('/api/portfolio/purchase', async (req, res) => {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Missing auth token' });
  }

  const payload = req.body || {};
  const { planId, planName, planType, amount, amountLabel, returnLabel, returnPercent, durationLabel, premium } = payload;
  const investmentAmount = Number(amount || 0);
  const returnPct = Number(returnPercent || 0);

  if (investmentAmount <= 0) {
    return res.status(400).json({ error: 'Plan amount is required' });
  }

  if (![30, 37].includes(returnPct)) {
    return res.status(400).json({ error: 'Invalid plan return percentage' });
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  if (user.balance < investmentAmount) {
    return res.status(400).json({ error: 'Wallet balance is insufficient' });
  }

  try {
    const transaction = await purchaseInvestment({
      userId: user.id,
      planId,
      planName,
      planType,
      amount: investmentAmount,
      amountLabel,
      returnLabel,
      returnPercent: returnPct,
      durationLabel: durationLabel || '30 Working Days',
      premium,
    });

    const winnerUser = await prisma.user.findUnique({ where: { id: session.userId }, include: { referredBy: true } });
    if (winnerUser?.referredBy) {
      const referralAmount = investmentAmount >= 100000 && investmentAmount <= 300000 ? 10000 : investmentAmount >= 5000 && investmentAmount <= 50000 ? 500 : 0;
      if (referralAmount > 0) {
        await prisma.$transaction(async (tx) => {
          await tx.user.update({
            where: { id: winnerUser.referredBy.id },
            data: {
              balance: { increment: referralAmount },
              referralBonusEarned: { increment: referralAmount },
              referralCount: { increment: 1 },
            },
          });

          await tx.transaction.create({
            data: {
              id: createId(),
              type: 'deposit',
              amount: referralAmount,
              status: 'completed',
              paymentMethod: 'referral_bonus',
              description: `Referral bonus from ${winnerUser.username}`,
              transactionId: `REF-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              userId: winnerUser.referredBy.id,
            },
          });
        });
      }
    }

    const transactions = await prisma.transaction.findMany({
      where: { userId: user.id, type: 'investment' },
      orderBy: { createdAt: 'desc' },
    });
    const plans = transactions.map(buildPortfolioPlan);

    const updatedUser = await prisma.user.findUnique({ where: { id: user.id } });
    res.json({ balance: updatedUser.balance, plans, totalInvested: plans.reduce((sum, plan) => sum + plan.amount, 0), investmentId: transaction.id });
  } catch (error) {
    console.error('[purchase] Failed to create investment', error);
    res.status(500).json({ error: 'Failed to create investment' });
  }
});

app.post('/api/investment/reinvest', async (req, res) => {
  const session = await getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ error: 'Missing auth token' });
  }

  const { investmentId } = req.body || {};
  if (!investmentId) {
    return res.status(400).json({ error: 'Investment ID is required for reinvestment' });
  }

  try {
    const newInvestment = await reinvestInvestment({ userId: session.userId, investmentId });
    const transactions = await prisma.transaction.findMany({
      where: { userId: session.userId, type: 'investment' },
      orderBy: { createdAt: 'desc' },
    });
    const plans = transactions.map(buildPortfolioPlan);

    res.json({ message: 'Reinvestment created successfully.', investmentId: newInvestment.id, plans, totalInvested: plans.reduce((sum, plan) => sum + plan.amount, 0) });
  } catch (error) {
    console.error('[reinvest] Failed to create reinvestment', error);
    res.status(400).json({ error: error.message || 'Failed to create reinvestment' });
  }
});

app.post('/api/wallet/deposit', upload.single('proof'), async (req, res) => {
  const session = await getSessionFromRequest(req);
  const { amount, paymentMethod, utrNumber } = req.body || {};
  if (!session) {
    return res.status(401).json({ error: 'Missing auth token' });
  }

  const depositAmount = Number(amount || 0);
  if (!depositAmount || depositAmount < 100) {
    return res.status(400).json({ error: 'Deposit amount must be at least 100' });
  }
  if (!paymentMethod) {
    return res.status(400).json({ error: 'Payment method is required' });
  }
  if (!utrNumber || !String(utrNumber).trim()) {
    return res.status(400).json({ error: 'UTR number is required' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Payment proof screenshot is required' });
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const proofUrl = `/admin/uploads/${req.file.filename}`;
  const transaction = await prisma.transaction.create({
    data: {
      id: createId(),
      type: 'deposit',
      amount: depositAmount,
      status: 'verification_required',
      paymentMethod,
      description: `Deposit request via ${paymentMethod}`,
      transactionId: `DEP-${Date.now()}`,
      userId: user.id,
      utrNumber: String(utrNumber).trim(),
      proofUrl,
      verificationStatus: 'pending',
    },
  });

  res.json({ message: 'Deposit request submitted', transactionId: transaction.transactionId, status: transaction.status });
});

app.post('/api/wallet/withdraw', async (req, res) => {
  const session = await getSessionFromRequest(req);
  const { amount, paymentMethod } = req.body;
  if (!session) {
    return res.status(401).json({ error: 'Missing auth token' });
  }
  if (!amount || amount < 100) {
    return res.status(400).json({ error: 'Withdrawal amount must be at least 100' });
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }
  if (user.balance < amount) {
    return res.status(400).json({ error: 'Insufficient balance' });
  }

  const updatedUser = await prisma.user.update({
    where: { id: user.id },
    data: { balance: { decrement: amount } },
  });

  await prisma.transaction.create({
    data: {
      id: createId(),
      type: 'withdraw',
      amount,
      status: 'pending',
      paymentMethod,
      description: 'Withdrawal request',
      transactionId: `WDR-${Date.now()}`,
      userId: user.id,
    },
  });

  res.json({ balance: updatedUser.balance, message: 'Withdrawal request submitted' });
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

cron.schedule('0 0 * * 1-5', async () => {
  console.log('[cron] Running daily investment earnings processor');
  try {
    await processDailyInvestmentEarnings();
  } catch (error) {
    console.error('[cron] Earnings processor failed', error);
  }
}, {
  timezone: 'UTC',
});

processDailyInvestmentEarnings().catch((error) => {
  console.error('[startup] Failed to run daily earnings processor', error);
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Backend server running on http://0.0.0.0:${port}`);
  console.log(`Backend server reachable at http://10.68.147.108:${port}`);
});
