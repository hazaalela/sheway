const nodemailer = require('nodemailer');

let smtpTransporter;

function getSmtpTransporter() {
  if (smtpTransporter) return smtpTransporter;

  const required = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length) {
    throw new Error(`SMTP yapılandırması eksik: ${missing.join(', ')}`);
  }

  smtpTransporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
  return smtpTransporter;
}

async function sendEmail({ to, subject, text }) {
  const mode = process.env.EMAIL_TRANSPORT || (process.env.NODE_ENV === 'production' ? 'smtp' : 'console');
  if (mode === 'console') {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Üretim ortamında console e-posta taşıması kullanılamaz.');
    }
    console.info(`[SheWay geliştirme e-postası] Kime: ${to}\nKonu: ${subject}\n${text}`);
    return { mode: 'console' };
  }
  if (mode !== 'smtp') throw new Error('EMAIL_TRANSPORT yalnızca console veya smtp olabilir.');

  await getSmtpTransporter().sendMail({
    from: process.env.SMTP_FROM,
    to,
    subject,
    text
  });
  return { mode: 'smtp' };
}

async function sendVerificationEmail(email, verificationUrl) {
  return sendEmail({
    to: email,
    subject: 'SheWay e-posta adresini doğrula',
    text: `SheWay hesabını doğrulamak için bu bağlantıyı aç:\n\n${verificationUrl}\n\nBağlantı 24 saat geçerlidir. Bu isteği sen yapmadıysan e-postayı yok sayabilirsin.`
  });
}

async function sendPasswordResetEmail(email, resetUrl) {
  return sendEmail({
    to: email,
    subject: 'SheWay şifre yenileme bağlantısı',
    text: `Şifreni yenilemek için bu bağlantıyı aç:\n\n${resetUrl}\n\nBağlantı 60 dakika geçerlidir. Bu isteği sen yapmadıysan e-postayı yok sayabilirsin.`
  });
}

module.exports = { sendVerificationEmail, sendPasswordResetEmail };
