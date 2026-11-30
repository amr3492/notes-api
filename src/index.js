const { openDb } = require('./db');
const { createApp } = require('./app');

if (!process.env.JWT_SECRET) console.warn('JWT_SECRET is not set: using an insecure development secret.');
const app = createApp(openDb());
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Notes API on http://localhost:${port}`));
