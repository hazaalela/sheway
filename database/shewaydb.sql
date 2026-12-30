-- SheWay SQL Server schema. Safe to rerun: existing database/tables are preserved.
IF DB_ID(N'SheWayDB') IS NULL
BEGIN
    CREATE DATABASE [SheWayDB];
END;
GO

USE [SheWayDB];
GO

IF OBJECT_ID(N'dbo.users', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.users (
        user_id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_users PRIMARY KEY,
        username NVARCHAR(30) NOT NULL,
        email NVARCHAR(254) NOT NULL,
        password_hash NVARCHAR(255) NULL,
        email_verified BIT NOT NULL CONSTRAINT DF_users_email_verified DEFAULT (0),
        terms_accepted_at DATETIME2(0) NULL,
        token_version INT NOT NULL CONSTRAINT DF_users_token_version DEFAULT (0),
        account_status NVARCHAR(20) NOT NULL CONSTRAINT DF_users_account_status DEFAULT (N'active'),
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_users_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT UQ_users_username UNIQUE (username),
        CONSTRAINT UQ_users_email UNIQUE (email),
        CONSTRAINT CK_users_account_status CHECK (account_status IN (N'active', N'suspended', N'deleted'))
    );
END;
GO

IF COL_LENGTH(N'dbo.users', N'terms_accepted_at') IS NULL
BEGIN
    ALTER TABLE dbo.users ADD terms_accepted_at DATETIME2(0) NULL;
END;
GO

IF COL_LENGTH(N'dbo.users', N'token_version') IS NULL
BEGIN
    ALTER TABLE dbo.users ADD token_version INT NOT NULL CONSTRAINT DF_users_token_version DEFAULT (0) WITH VALUES;
END;
GO

IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID(N'dbo.users') AND name = N'password_hash' AND is_nullable = 0
)
BEGIN
    ALTER TABLE dbo.users ALTER COLUMN password_hash NVARCHAR(255) NULL;
END;
GO

IF OBJECT_ID(N'dbo.auth_tokens', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.auth_tokens (
        auth_token_id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_auth_tokens PRIMARY KEY,
        user_id INT NOT NULL,
        purpose NVARCHAR(30) NOT NULL,
        token_hash CHAR(64) NOT NULL,
        expires_at DATETIME2(0) NOT NULL,
        used_at DATETIME2(0) NULL,
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_auth_tokens_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_auth_tokens_users FOREIGN KEY (user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT UQ_auth_tokens_hash UNIQUE (token_hash),
        CONSTRAINT CK_auth_tokens_purpose CHECK (purpose IN (N'email_verification', N'password_reset'))
    );
END;
GO

IF OBJECT_ID(N'dbo.oauth_accounts', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.oauth_accounts (
        oauth_account_id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_oauth_accounts PRIMARY KEY,
        user_id INT NOT NULL,
        provider NVARCHAR(30) NOT NULL,
        provider_subject NVARCHAR(255) NOT NULL,
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_oauth_accounts_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_oauth_accounts_users FOREIGN KEY (user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT UQ_oauth_accounts_provider_subject UNIQUE (provider, provider_subject),
        CONSTRAINT UQ_oauth_accounts_user_provider UNIQUE (user_id, provider),
        CONSTRAINT CK_oauth_accounts_provider CHECK (provider = N'google')
    );
END;
GO

IF OBJECT_ID(N'dbo.profiles', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.profiles (
        user_id INT NOT NULL CONSTRAINT PK_profiles PRIMARY KEY,
        full_name NVARCHAR(120) NULL,
        phone NVARCHAR(30) NULL,
        blood_group NVARCHAR(3) NULL,
        share_blood_group BIT NOT NULL CONSTRAINT DF_profiles_share_blood_group DEFAULT (0),
        updated_at DATETIME2(0) NOT NULL CONSTRAINT DF_profiles_updated_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_profiles_users FOREIGN KEY (user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT CK_profiles_blood_group CHECK (blood_group IS NULL OR blood_group IN (N'A+', N'A-', N'B+', N'B-', N'AB+', N'AB-', N'O+', N'O-'))
    );
END;
GO

IF OBJECT_ID(N'dbo.friendships', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.friendships (
        friendship_id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_friendships PRIMARY KEY,
        requester_id INT NOT NULL,
        addressee_id INT NOT NULL,
        status NVARCHAR(10) NOT NULL CONSTRAINT DF_friendships_status DEFAULT (N'pending'),
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_friendships_created_at DEFAULT (SYSUTCDATETIME()),
        updated_at DATETIME2(0) NULL,
        CONSTRAINT FK_friendships_requester FOREIGN KEY (requester_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT FK_friendships_addressee FOREIGN KEY (addressee_id) REFERENCES dbo.users(user_id),
        CONSTRAINT UQ_friendships_pair UNIQUE (requester_id, addressee_id),
        CONSTRAINT CK_friendships_different_users CHECK (requester_id <> addressee_id),
        CONSTRAINT CK_friendships_status CHECK (status IN (N'pending', N'accepted', N'rejected', N'blocked'))
    );
END;
GO

IF OBJECT_ID(N'dbo.conversations', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.conversations (
        conversation_id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_conversations PRIMARY KEY,
        user_one_id INT NOT NULL,
        user_two_id INT NOT NULL,
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_conversations_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_conversations_user_one FOREIGN KEY (user_one_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT FK_conversations_user_two FOREIGN KEY (user_two_id) REFERENCES dbo.users(user_id),
        CONSTRAINT UQ_conversations_user_pair UNIQUE (user_one_id, user_two_id),
        CONSTRAINT CK_conversations_ordered_users CHECK (user_one_id < user_two_id)
    );
END;
GO

IF OBJECT_ID(N'dbo.messages', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.messages (
        message_id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_messages PRIMARY KEY,
        conversation_id INT NOT NULL,
        sender_id INT NOT NULL,
        message_text NVARCHAR(MAX) NOT NULL,
        sent_at DATETIME2(0) NOT NULL CONSTRAINT DF_messages_sent_at DEFAULT (SYSUTCDATETIME()),
        read_at DATETIME2(0) NULL,
        CONSTRAINT FK_messages_conversations FOREIGN KEY (conversation_id) REFERENCES dbo.conversations(conversation_id) ON DELETE CASCADE,
        CONSTRAINT FK_messages_sender FOREIGN KEY (sender_id) REFERENCES dbo.users(user_id)
    );
END;
GO

IF OBJECT_ID(N'dbo.emergency_contacts', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.emergency_contacts (
        emergency_contact_id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_emergency_contacts PRIMARY KEY,
        owner_user_id INT NOT NULL,
        contact_name NVARCHAR(120) NOT NULL,
        contact_phone NVARCHAR(30) NOT NULL,
        relationship NVARCHAR(60) NULL,
        linked_user_id INT NULL,
        priority_order TINYINT NOT NULL CONSTRAINT DF_emergency_contacts_priority DEFAULT (1),
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_emergency_contacts_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_emergency_contacts_owner FOREIGN KEY (owner_user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT FK_emergency_contacts_linked_user FOREIGN KEY (linked_user_id) REFERENCES dbo.users(user_id)
    );
END;
GO

IF OBJECT_ID(N'dbo.safe_locations', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.safe_locations (
        safe_location_id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_safe_locations PRIMARY KEY,
        name NVARCHAR(200) NOT NULL,
        category NVARCHAR(20) NOT NULL,
        address NVARCHAR(400) NULL,
        latitude DECIMAL(9,6) NOT NULL,
        longitude DECIMAL(9,6) NOT NULL,
        data_source NVARCHAR(100) NOT NULL,
        opening_status NVARCHAR(10) NOT NULL CONSTRAINT DF_safe_locations_opening_status DEFAULT (N'unknown'),
        last_verified_at DATETIME2(0) NULL,
        CONSTRAINT CK_safe_locations_category CHECK (category IN (N'hospital', N'police', N'pharmacy', N'mosque', N'business', N'other')),
        CONSTRAINT CK_safe_locations_latitude CHECK (latitude BETWEEN -90 AND 90),
        CONSTRAINT CK_safe_locations_longitude CHECK (longitude BETWEEN -180 AND 180),
        CONSTRAINT CK_safe_locations_opening_status CHECK (opening_status IN (N'open', N'closed', N'unknown'))
    );
END;
GO

IF OBJECT_ID(N'dbo.emergency_alerts', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.emergency_alerts (
        emergency_alert_id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_emergency_alerts PRIMARY KEY,
        user_id INT NOT NULL,
        trigger_type NVARCHAR(20) NOT NULL,
        latitude DECIMAL(9,6) NULL,
        longitude DECIMAL(9,6) NULL,
        status NVARCHAR(12) NOT NULL CONSTRAINT DF_emergency_alerts_status DEFAULT (N'active'),
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_emergency_alerts_created_at DEFAULT (SYSUTCDATETIME()),
        resolved_at DATETIME2(0) NULL,
        CONSTRAINT FK_emergency_alerts_users FOREIGN KEY (user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT CK_emergency_alerts_trigger CHECK (trigger_type IN (N'button', N'voice_yardim', N'voice_imdat')),
        CONSTRAINT CK_emergency_alerts_status CHECK (status IN (N'active', N'resolved', N'cancelled')),
        CONSTRAINT CK_emergency_alerts_latitude CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
        CONSTRAINT CK_emergency_alerts_longitude CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180)
    );
END;
GO

IF OBJECT_ID(N'dbo.journey_shares', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.journey_shares (
        journey_share_id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_journey_shares PRIMARY KEY,
        owner_user_id INT NOT NULL,
        share_token_hash CHAR(64) NOT NULL,
        destination NVARCHAR(200) NOT NULL,
        current_latitude DECIMAL(9,6) NULL,
        current_longitude DECIMAL(9,6) NULL,
        location_accuracy_meters DECIMAL(9,2) NULL,
        battery_percent TINYINT NULL,
        status NVARCHAR(12) NOT NULL CONSTRAINT DF_journey_shares_status DEFAULT (N'active'),
        estimated_arrival_at DATETIME2(0) NOT NULL,
        expires_at DATETIME2(0) NOT NULL,
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_journey_shares_created_at DEFAULT (SYSUTCDATETIME()),
        updated_at DATETIME2(0) NOT NULL CONSTRAINT DF_journey_shares_updated_at DEFAULT (SYSUTCDATETIME()),
        checked_in_at DATETIME2(0) NULL,
        CONSTRAINT FK_journey_shares_users FOREIGN KEY (owner_user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT UQ_journey_shares_token_hash UNIQUE (share_token_hash),
        CONSTRAINT CK_journey_shares_status CHECK (status IN (N'active', N'overdue', N'completed', N'cancelled', N'expired')),
        CONSTRAINT CK_journey_shares_latitude CHECK (current_latitude IS NULL OR current_latitude BETWEEN -90 AND 90),
        CONSTRAINT CK_journey_shares_longitude CHECK (current_longitude IS NULL OR current_longitude BETWEEN -180 AND 180),
        CONSTRAINT CK_journey_shares_battery CHECK (battery_percent IS NULL OR battery_percent BETWEEN 0 AND 100)
    );
END;
GO

IF COL_LENGTH(N'dbo.journey_shares', N'location_accuracy_meters') IS NULL
    ALTER TABLE dbo.journey_shares ADD location_accuracy_meters DECIMAL(9,2) NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_journey_shares_accuracy')
    ALTER TABLE dbo.journey_shares ADD CONSTRAINT CK_journey_shares_accuracy CHECK (location_accuracy_meters IS NULL OR location_accuracy_meters BETWEEN 0 AND 100000);
GO

IF OBJECT_ID(N'dbo.risk_zones', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.risk_zones (
        risk_zone_id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_risk_zones PRIMARY KEY,
        zone_name NVARCHAR(160) NOT NULL,
        center_latitude DECIMAL(9,6) NOT NULL,
        center_longitude DECIMAL(9,6) NOT NULL,
        radius_meters SMALLINT NOT NULL,
        severity NVARCHAR(12) NOT NULL,
        start_hour_local TINYINT NOT NULL,
        end_hour_local TINYINT NOT NULL,
        source NVARCHAR(120) NOT NULL,
        reviewed_at DATETIME2(0) NULL,
        valid_until DATETIME2(0) NULL,
        CONSTRAINT CK_risk_zones_severity CHECK (severity IN (N'advisory', N'elevated')),
        CONSTRAINT CK_risk_zones_hours CHECK (start_hour_local BETWEEN 0 AND 23 AND end_hour_local BETWEEN 0 AND 23),
        CONSTRAINT CK_risk_zones_radius CHECK (radius_meters BETWEEN 50 AND 5000),
        CONSTRAINT CK_risk_zones_latitude CHECK (center_latitude BETWEEN -90 AND 90),
        CONSTRAINT CK_risk_zones_longitude CHECK (center_longitude BETWEEN -180 AND 180)
    );
END;
GO

IF OBJECT_ID(N'dbo.user_reports', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.user_reports (
        user_report_id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_user_reports PRIMARY KEY,
        user_id INT NOT NULL,
        latitude DECIMAL(9,6) NOT NULL,
        longitude DECIMAL(9,6) NOT NULL,
        report_type NVARCHAR(24) NOT NULL,
        note NVARCHAR(300) NULL,
        status NVARCHAR(12) NOT NULL CONSTRAINT DF_user_reports_status DEFAULT (N'visible'),
        reported_at DATETIME2(0) NOT NULL CONSTRAINT DF_user_reports_reported_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_user_reports_users FOREIGN KEY (user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT CK_user_reports_type CHECK (report_type IN (N'poor_lighting', N'isolated', N'hazard', N'harassment', N'other')),
        CONSTRAINT CK_user_reports_status CHECK (status IN (N'visible', N'under_review', N'removed')),
        CONSTRAINT CK_user_reports_latitude CHECK (latitude BETWEEN -90 AND 90),
        CONSTRAINT CK_user_reports_longitude CHECK (longitude BETWEEN -180 AND 180)
    );
END;
GO

IF OBJECT_ID(N'dbo.sos_logs', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.sos_logs (
        sos_log_id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_sos_logs PRIMARY KEY,
        user_id INT NOT NULL,
        trigger_type NVARCHAR(12) NOT NULL,
        latitude DECIMAL(9,6) NULL,
        longitude DECIMAL(9,6) NULL,
        status NVARCHAR(12) NOT NULL CONSTRAINT DF_sos_logs_status DEFAULT (N'active'),
        triggered_at DATETIME2(0) NOT NULL CONSTRAINT DF_sos_logs_triggered_at DEFAULT (SYSUTCDATETIME()),
        resolved_at DATETIME2(0) NULL,
        CONSTRAINT FK_sos_logs_users FOREIGN KEY (user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT CK_sos_logs_trigger CHECK (trigger_type IN (N'button', N'shake', N'voice')),
        CONSTRAINT CK_sos_logs_status CHECK (status IN (N'active', N'cancelled', N'resolved')),
        CONSTRAINT CK_sos_logs_latitude CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
        CONSTRAINT CK_sos_logs_longitude CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180)
    );
END;
GO

IF OBJECT_ID(N'dbo.user_statuses', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.user_statuses (
        user_id INT NOT NULL CONSTRAINT PK_user_statuses PRIMARY KEY,
        status NVARCHAR(16) NOT NULL,
        updated_at DATETIME2(0) NOT NULL CONSTRAINT DF_user_statuses_updated_at DEFAULT (SYSUTCDATETIME()),
        expires_at DATETIME2(0) NOT NULL,
        CONSTRAINT FK_user_statuses_users FOREIGN KEY (user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE,
        CONSTRAINT CK_user_statuses_value CHECK (status IN (N'on_route', N'home_safe', N'at_campus', N'busy'))
    );
END;
GO

IF OBJECT_ID(N'dbo.notifications', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.notifications (
        notification_id BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_notifications PRIMARY KEY,
        user_id INT NOT NULL,
        notification_type NVARCHAR(40) NOT NULL,
        notification_text NVARCHAR(500) NOT NULL,
        is_read BIT NOT NULL CONSTRAINT DF_notifications_is_read DEFAULT (0),
        created_at DATETIME2(0) NOT NULL CONSTRAINT DF_notifications_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_notifications_users FOREIGN KEY (user_id) REFERENCES dbo.users(user_id) ON DELETE CASCADE
    );
END;
GO

IF COL_LENGTH(N'dbo.emergency_contacts', N'linked_user_id') IS NULL
BEGIN
    ALTER TABLE dbo.emergency_contacts ADD linked_user_id INT NULL;
END;
GO
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_emergency_contacts_linked_user')
BEGIN
    ALTER TABLE dbo.emergency_contacts
        ADD CONSTRAINT FK_emergency_contacts_linked_user FOREIGN KEY (linked_user_id) REFERENCES dbo.users(user_id);
END;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_friendships_addressee_status' AND object_id = OBJECT_ID(N'dbo.friendships'))
    CREATE INDEX IX_friendships_addressee_status ON dbo.friendships (addressee_id, status);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_messages_conversation_sent_at' AND object_id = OBJECT_ID(N'dbo.messages'))
    CREATE INDEX IX_messages_conversation_sent_at ON dbo.messages (conversation_id, sent_at);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_messages_sender_id' AND object_id = OBJECT_ID(N'dbo.messages'))
    CREATE INDEX IX_messages_sender_id ON dbo.messages (sender_id);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_emergency_contacts_owner_priority' AND object_id = OBJECT_ID(N'dbo.emergency_contacts'))
    CREATE INDEX IX_emergency_contacts_owner_priority ON dbo.emergency_contacts (owner_user_id, priority_order);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_emergency_contacts_linked_user' AND object_id = OBJECT_ID(N'dbo.emergency_contacts'))
    CREATE INDEX IX_emergency_contacts_linked_user ON dbo.emergency_contacts (linked_user_id) WHERE linked_user_id IS NOT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_safe_locations_category' AND object_id = OBJECT_ID(N'dbo.safe_locations'))
    CREATE INDEX IX_safe_locations_category ON dbo.safe_locations (category);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_emergency_alerts_user_created_at' AND object_id = OBJECT_ID(N'dbo.emergency_alerts'))
    CREATE INDEX IX_emergency_alerts_user_created_at ON dbo.emergency_alerts (user_id, created_at DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_journey_shares_owner_status' AND object_id = OBJECT_ID(N'dbo.journey_shares'))
    CREATE INDEX IX_journey_shares_owner_status ON dbo.journey_shares (owner_user_id, status, expires_at);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_user_reports_area_time' AND object_id = OBJECT_ID(N'dbo.user_reports'))
    CREATE INDEX IX_user_reports_area_time ON dbo.user_reports (reported_at DESC, status, latitude, longitude);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_sos_logs_user_time' AND object_id = OBJECT_ID(N'dbo.sos_logs'))
    CREATE INDEX IX_sos_logs_user_time ON dbo.sos_logs (user_id, triggered_at DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_notifications_user_created_at' AND object_id = OBJECT_ID(N'dbo.notifications'))
    CREATE INDEX IX_notifications_user_created_at ON dbo.notifications (user_id, created_at DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_auth_tokens_user_purpose' AND object_id = OBJECT_ID(N'dbo.auth_tokens'))
    CREATE INDEX IX_auth_tokens_user_purpose ON dbo.auth_tokens (user_id, purpose, created_at DESC);
GO
