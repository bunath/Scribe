-- Schéma dédié Martinews Scribe; ne modifie pas la base Presence.
-- À exécuter avec la base martinews_scribe sélectionnée.
CREATE TABLE IF NOT EXISTS scribe_workspaces (
  sheet_id VARCHAR(120) NOT NULL,
  sheet_name VARCHAR(120) NOT NULL,
  meta_json LONGTEXT NOT NULL,
  row_version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (sheet_id),
  KEY idx_scribe_sheet_name (sheet_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
