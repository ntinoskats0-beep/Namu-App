const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { GoogleGenAI } = require('@google/genai');

const app = express();
app.use(cors());
app.use(express.json({ limit: '15mb' }));

// Φάκελος για τις φωτογραφίες των θεραπευτριών
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR);
app.use('/uploads', express.static(UPLOADS_DIR));

// Εξυπηρέτηση του SN7 Admin Panel από τον φάκελο public
app.use(express.static(path.join(__dirname, 'public')));

// Ρυθμίσεις API (Environment Variables στον server)
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || 'sn7_secret_token';
const PUBLIC_URL = process.env.PUBLIC_URL || '';
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Αποθήκευση δεδομένων SN7
const DB_FILE = path.join(__dirname, 'sn7_data.json');
let db = fs.existsSync(DB_FILE)
  ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
  : {
      whatsappNumber: '',
      whatsappConnected: false,
      therapists: [],
      services: [
        { id: 's1', name: 'Χαλαρωτικό Μασάζ', duration: 60, price: 60 },
        { id: 's2', name: 'Deep Tissue Μασάζ', duration: 60, price: 75 },
        { id: 's3', name: 'Αρωματοθεραπεία', duration: 90, price: 95 }
      ],
      areas: [
        { id: 'a1', name: 'Κέντρο Αθήνας', fee: 0 },
        { id: 'a2', name: 'Νότια Προάστια (Γλυφάδα/Βούλα)', fee: 10 },
        { id: 'a3', name: 'Βόρεια Προάστια (Κηφισιά/Μαρούσι)', fee: 10 }
      ],
      appointments: [],
      notifications: []
    };

function saveDB() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

const chatSessions = {};

// ==========================================
// 1. API ΓΙΑ ΤΟ SN7 ADMIN PANEL
// ==========================================
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => cb(null, Date.now() + path.extname(file.originalname))
});
const upload = multer({ storage });

app.post('/api/upload-photo', upload.single('photo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Δεν βρέθηκε φωτογραφία' });
  const baseUrl = PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const photoUrl = `${baseUrl}/uploads/${req.file.filename}`;
  res.json({ url: photoUrl });
});

app.get('/api/state', (req, res) => res.json(db));

app.post('/api/state', (req, res) => {
  db = { ...db, ...req.body };
  saveDB();
  res.json({ ok: true });
});

// ==========================================
// 2. ΒΟΗΘΗΤΙΚΕΣ ΣΥΝΑΡΤΗΣΕΙΣ WHATSAPP
// ==========================================
async function sendWhatsAppText(to, text) {
  if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID || !to) return;
  await fetch(`https://graph.facebook.com/v20.0/${PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body: text }
    })
  });
}

async function sendWhatsAppImage(to, imageUrl, caption) {
  if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID || !to) return;
  await fetch(`https://graph.facebook.com/v20.0/${PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'image',
      image: { link: imageUrl, caption }
    })
  });
}

function getFreeSlots(therapist) {
  const booked = db.appointments
    .filter(a => a.therapistId === therapist.id)
    .map(a => a.time);
  const [startH] = (therapist.shiftStart || '10:00').split(':').map(Number);
  const [endH] = (therapist.shiftEnd || '22:00').split(':').map(Number);
  const free = [];
  for (let h = startH; h < endH; h++) {
    const slot = `${String(h).padStart(2, '0')}:00`;
    if (!booked.includes(slot)) free.push(slot);
  }
  return free;
}

// ==========================================
// 3. WEBHOOK WHATSAPP
// ==========================================
app.get('/webhook', (req, res) => {
  if (req.query['hub.verify_token'] === VERIFY_TOKEN) {
    return res.status(200).send(req.query['hub.challenge']);
  }
  res.sendStatus(403);
});

app.post('/webhook', async (req, res) => {
  res.sendStatus(200);
  try {
    if (!db.whatsappConnected) return;

    const message = req.body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (!message || message.type !== 'text') return;

    const customerPhone = message.from;
    const userText = message.text.body.trim();
    const activeTherapists = db.therapists.filter(t => t.active);

    if (!chatSessions[customerPhone]) {
      chatSessions[customerPhone] = { history: [] };

      await sendWhatsAppText(
        customerPhone,
        'Καλώς ήρθατε στην SN7 Κατ’ Οίκον Μασάζ! ✨\nΠώς μπορούμε να σας εξυπηρετήσουμε σήμερα; Σας στέλνουμε αμέσως τις διαθέσιμες θεραπεύτριες, τα είδη μασάζ και τις τιμές μας:'
      );

      if (activeTherapists.length === 0) {
        await sendWhatsAppText(
          customerPhone,
          'Αυτή τη στιγμή δεν υπάρχει διαθέσιμη θεραπεύτρια στη βάρδια. Πείτε μας για ποια ώρα ενδιαφέρεστε να σας ενημερώσουμε!'
        );
      } else {
        for (const t of activeTherapists) {
          const freeHours = getFreeSlots(t).join(', ') || 'Κατόπιν συνεννόησης';
          const specs = (t.specialties && t.specialties.length) ? t.specialties.join(', ') : 'Όλα τα είδη μασάζ';
          const caption = `✨ *${t.name}*\n💆‍♀️ Είδη μασάζ: ${specs}\n🕒 Διαθέσιμες ώρες σήμερα: ${freeHours}`;
          if (t.photo && t.photo.startsWith('http')) {
            await sendWhatsAppImage(customerPhone, t.photo, caption);
          } else {
            await sendWhatsAppText(customerPhone, caption);
          }
        }
      }

      const servicesList = db.services
        .map(s => `• ${s.name} (${s.duration}'): *${s.price}€*`)
        .join('\n');
      const areasList = db.areas
        .map(a => `• ${a.name}: ${Number(a.fee) === 0 ? 'Δωρεάν μετακίνηση' : `+${a.fee}€ μεταφορικά`}`)
        .join('\n');

      await sendWhatsAppText(
        customerPhone,
        `📋 *Είδη Μασάζ & Τιμές:*\n${servicesList}\n\n🚗 *Περιοχές & Μεταφορικά:*\n${areasList}\n\nΠείτε μας ποια θεραπεύτρια προτιμάτε, ποιο μασάζ, τι ώρα και σε ποια περιοχή/διεύθυνση βρίσκεστε!`
      );
      return;
    }

    const session = chatSessions[customerPhone];
    session.history.push({ role: 'user', text: userText });

    const systemPrompt = `
Είσαι ο ψηφιακός βοηθός της εταιρείας κατ' οίκον μασάζ "SN7". Μιλάς ευγενικά, φυσικά και σύντομα στα Ελληνικά.
Στόχος σου:
1. Να ενημερώνεις τον πελάτη για τιμές μασάζ, μεταφορικά ανά περιοχή και διαθέσιμες ώρες.
2. Να συλλέξεις ΟΛΑ τα παρακάτω στοιχεία για να κλείσεις το ραντεβού:
   - Θεραπεύτρια (από τις ενεργές)
   - Είδος μασάζ
   - Ώρα ραντεβού (από τις ελεύθερες ώρες)
   - Περιοχή & Ακριβής Διεύθυνση (οδός, αριθμός, όροφος/κουδούνι)
   - Όνομα πελάτη

ΔΕΔΟΜΕΝΑ ΣΗΜΕΡΑ:
Ενεργές Θεραπεύτριες: ${JSON.stringify(
      activeTherapists.map(t => ({
        id: t.id,
        name: t.name,
        specialties: t.specialties,
        freeHours: getFreeSlots(t)
      }))
    )}
Υπηρεσίες & Τιμές: ${JSON.stringify(db.services)}
Περιοχές & Μεταφορικά: ${JSON.stringify(db.areas)}

ΚΑΝΟΝΑΣ ΚΛΕΙΣΙΜΑΤΟΣ:
Όταν ο πελάτης συμφωνήσει ρητά σε θεραπεύτρια, μασάζ, ώρα, διεύθυνση και συνολικό κόστος (τιμή μασάζ + μεταφορικά), απάντησέ του επιβεβαιωτικά και πρόσθεσε στο ΤΕΛΟΣ της απάντησής σου ΑΚΡΙΒΩΣ αυτό το JSON block (τίποτα άλλο μετά από αυτό):
###BOOKING_JSON###
{"therapistId":"...","therapistName":"...","serviceName":"...","time":"HH:00","area":"...","address":"...","customerName":"...","servicePrice":0,"transferFee":0,"totalPrice":0}
`;

    const conversationText = session.history
      .map(m => `${m.role === 'user' ? 'Πελάτης' : 'SN7'}: ${m.text}`)
      .join('\n');

    const aiResponse = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: `${systemPrompt}\n\nΣΥΖΗΤΗΣΗ:\n${conversationText}`
    });

    let replyText = aiResponse.text || '';

    if (replyText.includes('###BOOKING_JSON###')) {
      const [cleanReply, jsonPart] = replyText.split('###BOOKING_JSON###');
      replyText = cleanReply.trim();

      try {
        const booking = JSON.parse(jsonPart.trim());
        booking.id = 'apt_' + Date.now();
        booking.customerPhone = customerPhone;
        booking.createdAt = new Date().toLocaleTimeString('el-GR', {
          hour: '2-digit',
          minute: '2-digit'
        });

        db.appointments.push(booking);
        db.notifications.unshift({
          id: 'notif_' + Date.now(),
          text: `Νέο ραντεβού: ${booking.therapistName} στις ${booking.time} (${booking.area}) - ${booking.totalPrice}€`,
          time: booking.createdAt
        });
        saveDB();

        const clientFinalMsg =
          `✅ *Επιβεβαίωση Ραντεβού SN7*\n\n` +
          `👩‍⚕️ Θεραπεύτρια: *${booking.therapistName}*\n` +
          `💆‍♀️ Υπηρεσία: *${booking.serviceName}*\n` +
          `🕒 Ώρα: *${booking.time}*\n` +
          `📍 Διεύθυνση: *${booking.area}, ${booking.address}*\n` +
          `💶 Σύνολο: *${booking.totalPrice}€* (${booking.servicePrice}€ μασάζ + ${booking.transferFee}€ μεταφορικά)\n\n` +
          `Σας ευχαριστούμε! Η θεραπεύτρια θα είναι στην ώρα της.`;

        await sendWhatsAppText(customerPhone, clientFinalMsg);

        if (db.whatsappNumber) {
          const ownerMsg =
            `🔔 *ΝΕΟ ΚΛΕΙΣΜΕΝΟ ΡΑΝΤΕΒΟΥ (SN7)*\n\n` +
            `👩‍⚕️ Θεραπεύτρια: *${booking.therapistName}*\n` +
            `💆‍♀️ Μασάζ: *${booking.serviceName}*\n` +
            `🕒 Ώρα: *${booking.time}*\n` +
            `📍 Περιοχή/Διεύθυνση: *${booking.area} — ${booking.address}*\n` +
            `👤 Πελάτης: ${booking.customerName} (+${customerPhone})\n` +
            `💰 Ποσό: *${booking.totalPrice}€* (Μασάζ: ${booking.servicePrice}€ + Μεταφ: ${booking.transferFee}€)`;

          await sendWhatsAppText(db.whatsappNumber, ownerMsg);
        }

        delete chatSessions[customerPhone];
        return;
      } catch (e) {
        console.error('Σφάλμα JSON ραντεβού:', e);
      }
    }

    session.history.push({ role: 'model', text: replyText });
    await sendWhatsAppText(customerPhone, replyText);
  } catch (err) {
    console.error('Webhook Error:', err);
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`SN7 Server τρέχει στη θύρα ${PORT}`));
