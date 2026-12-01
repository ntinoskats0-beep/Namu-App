SN7 - Οδηγίες Γρήγορης Εγκατάστασης (Σωστή Δομή Φακέλων v3)

Περιεχόμενα πακέτου:
1. package.json -> Εξαρτήσεις Node.js (Start Command: npm start)
2. server.js -> Server Express + WhatsApp Webhook + Gemini AI
3. public/index.html -> Εφαρμογή διαχείρισης SN7 στη σωστή διαδρομή /public/index.html

Βήματα ανεβάσματος στο Render.com:
1. Ανεβάστε όλα τα αρχεία (με τον φάκελο public και το index.html μέσα του) σε ένα νέο repository στο GitHub.
2. Δημιουργήστε ένα νέο Web Service (Node) στο Render με Start Command: npm start.
3. Προσθέστε στα Environment Variables:
   - WHATSAPP_TOKEN
   - PHONE_NUMBER_ID
   - VERIFY_TOKEN = sn7_secret_token
   - GEMINI_API_KEY
   - PUBLIC_URL = https://το-link-σας.onrender.com
4. Συνδέστε στο Meta Developer Portal το Webhook:
   - Callback URL: https://το-link-σας.onrender.com/webhook
   - Verify Token: sn7_secret_token
