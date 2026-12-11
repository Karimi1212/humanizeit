// api/admin-users.js
// Serves the user list for karimi123.html. Runs server-side with the Admin SDK
// so it never needs client-readable Firestore rules — only a signed-in request
// from the admin email is allowed through.
import admin from 'firebase-admin';

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n')
    })
  });
}
const db = admin.firestore();

const ADMIN_EMAIL = 'hayatullahkarimi1212@gmail.com';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const decoded = await admin.auth().verifyIdToken(token);
    if (decoded.email !== ADMIN_EMAIL) return res.status(403).json({ error: 'Forbidden' });

    const snap = await db.collection('profiles').orderBy('created_at', 'desc').get();
    const profiles = snap.docs.map(doc => {
      const d = doc.data();
      return {
        email: d.email || '',
        plan: d.plan || 'free',
        requests_today: d.requests_today || 0,
        last_request_date: d.last_request_date || null,
        created_at: d.created_at ? d.created_at.toDate().toISOString() : null
      };
    });

    return res.status(200).json({ profiles });
  } catch (e) {
    console.error('admin-users error:', e);
    return res.status(401).json({ error: 'Unauthorized' });
  }
}
