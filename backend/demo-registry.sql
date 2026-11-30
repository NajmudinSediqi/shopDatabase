-- Apply only to a NEW, dedicated demo registry database. Never to the live shop.
CREATE TABLE IF NOT EXISTS demo_shops (
  id CHAR(36) PRIMARY KEY,
  email VARCHAR(255) NULL UNIQUE,
  state ENUM('free','provisioning','active','quarantined') NOT NULL DEFAULT 'free',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
