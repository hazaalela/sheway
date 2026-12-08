const sql = require('mssql/msnodesqlv8');

const config = {
  server: process.env.DB_SERVER,
  database: process.env.DB_NAME,
  driver: process.env.DB_ODBC_DRIVER,
  options: {
    trustedConnection: process.env.DB_TRUSTED_CONNECTION === 'true',
    encrypt: process.env.NODE_ENV === 'production',
    trustServerCertificate: process.env.NODE_ENV !== 'production'
  },
  pool: {
    max: 5,
    min: 0,
    idleTimeoutMillis: 30000
  }
};

let poolPromise;

async function getPool() {
  if (!poolPromise) {
    poolPromise = new sql.ConnectionPool(config).connect().catch((error) => {
      poolPromise = null;
      throw error;
    });
  }

  return poolPromise;
}

async function checkDatabaseConnection() {
  const pool = await getPool();
  const result = await pool.request().query('SELECT DB_NAME() AS databaseName');
  return result.recordset[0].databaseName;
}

module.exports = { sql, getPool, checkDatabaseConnection };
