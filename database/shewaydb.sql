CREATE DATABASE IF NOT EXISTS SheWayDB
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE SheWayDB;

-- 1. Kullanıcılar (İsteğe bağlı kan grubu ve gizlilik ayarlarıyla)
CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  username VARCHAR(40) NOT NULL UNIQUE,
  email VARCHAR(160) NOT NULL UNIQUE,
  phone VARCHAR(30) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  blood_type ENUM('A Rh+', 'A Rh-', 'B Rh+', 'B Rh-', 'AB Rh+', 'AB Rh-', '0 Rh+', '0 Rh-') NULL DEFAULT NULL,
  share_blood_in_emergency TINYINT(1) NOT NULL DEFAULT 0,
  show_online_status TINYINT(1) NOT NULL DEFAULT 0,
  show_read_receipts TINYINT(1) NOT NULL DEFAULT 1,
  location_permission TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 2. SheWay Arkadaşlıkları ve İstekleri (Acil durum kişilerinden ayrı)
CREATE TABLE IF NOT EXISTS friendships (
  id INT AUTO_INCREMENT PRIMARY KEY,
  requester_id INT NOT NULL,
  addressee_id INT NOT NULL,
  status ENUM('pending', 'accepted', 'blocked') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_friend_requester FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_friend_addressee FOREIGN KEY (addressee_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT uq_friend_pair UNIQUE (requester_id, addressee_id)
);

-- 3. Özel Mesajlaşma (DM)
CREATE TABLE IF NOT EXISTS direct_messages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  sender_id INT NOT NULL,
  receiver_id INT NOT NULL,
  message_text TEXT NOT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_dm_sender FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_dm_receiver FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 4. Kişilerim — Güvenilir Acil Durum Kişileri
CREATE TABLE IF NOT EXISTS emergency_contacts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  contact_name VARCHAR(120) NOT NULL,
  contact_phone VARCHAR(30) NOT NULL,
  relationship VARCHAR(60) NULL,
  priority_order TINYINT NOT NULL DEFAULT 1,
  linked_friend_id INT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_em_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_em_friend FOREIGN KEY (linked_friend_id) REFERENCES users(id) ON DELETE SET NULL
);

-- 5. Acil Durum & Sesli Tetikleme Kayıtları (YARDIM / İMDAT)
CREATE TABLE IF NOT EXISTS emergency_events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  trigger_type ENUM('button', 'voice_yardim', 'voice_imdat') NOT NULL,
  latitude DECIMAL(10, 7) NULL,
  longitude DECIMAL(10, 7) NULL,
  status ENUM('triggered', 'confirmed', 'cancelled') NOT NULL DEFAULT 'triggered',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ev_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);