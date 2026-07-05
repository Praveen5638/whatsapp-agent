const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

const dbPath = path.join(__dirname, 'database.db');
const schemaPath = path.join(__dirname, 'schema.sql');

const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error opening SQLite database:', err.message);
  } else {
    console.log('Connected to SQLite database at:', dbPath);
    initializeDatabase();
  }
});

// Run a SQL script (like schema.sql)
function runScript(scriptPath) {
  return new Promise((resolve, reject) => {
    fs.readFile(scriptPath, 'utf8', (err, data) => {
      if (err) {
        return reject(err);
      }
      db.exec(data, (execErr) => {
        if (execErr) {
          return reject(execErr);
        }
        resolve();
      });
    });
  });
}

async function initializeDatabase() {
  try {
    // Check if a standard table like Users exists
    db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='Users';", async (err, row) => {
      if (err) {
        console.error('Error checking schema:', err.message);
        return;
      }
      if (!row) {
        console.log('Database not initialized. Running schema.sql...');
        try {
          await runScript(schemaPath);
          console.log('Database schema initialized successfully.');
          
          // Seed a default Super Admin and Starter Subscription/Business if empty
          seedInitialData();
        } catch (schemaErr) {
          console.error('Error running schema.sql:', schemaErr.message);
        }
      } else {
        console.log('Database tables already exist. Skipping schema initialization.');
        seedInitialData();
      }
    });
  } catch (error) {
    console.error('Initialization error:', error);
  }
}

function seedInitialData() {
  // Let's create a super admin account: admin@wa.com / admin123
  db.get("SELECT * FROM Users WHERE email = 'admin@wa.com'", (err, row) => {
    if (!row) {
      db.run(
        "INSERT INTO Users (name, email, password, role, is_active) VALUES (?, ?, ?, ?, ?)",
        ['Super Admin', 'admin@wa.com', 'admin123', 'super_admin', 1],
        (insertErr) => {
          if (insertErr) {
            console.error('Error seeding super admin:', insertErr.message);
          } else {
            console.log('Seeded default super admin credentials: admin@wa.com / admin123');
          }
        }
      );
    }
  });
}

// Promise-based wrappers for sqlite3 methods
module.exports = {
  db,
  get: (sql, params = []) => {
    return new Promise((resolve, reject) => {
      db.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
  },
  all: (sql, params = []) => {
    return new Promise((resolve, reject) => {
      db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  },
  run: (sql, params = []) => {
    return new Promise((resolve, reject) => {
      db.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ id: this.lastID, changes: this.changes });
      });
    });
  },
  exec: (sql) => {
    return new Promise((resolve, reject) => {
      db.exec(sql, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }
};
