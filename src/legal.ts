// Terms of use and privacy notice for Match Centre viewers.
// DRAFTS written in plain English: have them reviewed by a UAE lawyer before relying on them.
// Changing the wording? Change TERMS_VERSION too: everyone is asked to accept the new version.
import { one } from './db.ts';
import { html, page, SITE } from './html.ts';

export const TERMS_VERSION = '2026-11-25';
const OPERATOR = process.env.OPERATOR_NAME ?? 'Polaris Altair';
export const contactEmail = () => one('SELECT value FROM settings WHERE key = ?', 'contact_email')?.value as string | undefined;
const contact = () => { const e = contactEmail(); return e ? html`<a href="mailto:${e}">${e}</a>` : html`the contact details on sport101.net`; };
const updated = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(TERMS_VERSION));

export function termsPage() {
  return page('Terms of use', html`<article class="legal">
    <h1>Terms of use</h1><p class="note">${SITE} · version of ${updated}</p>
    <h2>1. Who we are</h2>
    <p>The Match Centre at app.sport101.ae is run by ${OPERATOR} ("we", "us"). It shows fixtures, results, tables, discipline records and match reports for the competitions that use it.</p>
    <h2>2. Signing in</h2>
    <p>You sign in with your email address: we email you a link, and the link signs you in. Use your own email address, keep your sign-in links to yourself, and don't share your access. We may suspend access that is misused.</p>
    <h2>3. Using the Match Centre</h2>
    <p>You may use the Match Centre to follow matches for your own, non-commercial purposes. Please don't copy its content in bulk, use automated tools to collect data from it, republish it commercially, or try to interfere with how it works.</p>
    <h2>4. Young players</h2>
    <p>Many competitions involve players under 18. Respect their privacy: don't copy, collect or republish information about young players from the Match Centre. For youth competitions, player names may be shortened or not shown.</p>
    <h2>5. Results and accuracy</h2>
    <p>Results are generated from the referee's match record and may be corrected after a match. The official result is the one confirmed by the competition organiser. We work to keep the Match Centre accurate and available, but it is provided "as is" and may sometimes be unavailable or contain errors.</p>
    <h2>6. Content</h2>
    <p>The Match Centre, its design and its content belong to us or to the competition organisers.</p>
    <h2>7. Liability</h2>
    <p>As far as the law allows, we are not liable for any indirect or consequential loss arising from your use of the Match Centre. Nothing in these terms limits liability that cannot be limited by law.</p>
    <h2>8. Changes</h2>
    <p>We may update these terms. If we do, we will ask you to accept the new version the next time you sign in.</p>
    <h2>9. Law</h2>
    <p>These terms are governed by the laws of the United Arab Emirates as applied in the Emirate of Dubai.</p>
    <h2>10. Contact</h2>
    <p>Questions about these terms: ${contact()}.</p>
    <p class="note">See also our <a href="/privacy">privacy notice</a>.</p>
  </article>`);
}

export function privacyPage() {
  return page('Privacy notice', html`<article class="legal">
    <h1>Privacy notice</h1><p class="note">${SITE} · version of ${updated}</p>
    <p>${OPERATOR} runs the Match Centre and is responsible for the personal data described here. We follow the UAE Personal Data Protection Law (Federal Decree-Law No. 45 of 2021).</p>
    <h2>What we collect when you sign in</h2>
    <ul><li>Your email address.</li><li>Who you are, as you choose it (for example parent, player or coach).</li>
      <li>Whether you want news from us.</li><li>When you accepted our terms, which version, and when you sign in and visit.</li></ul>
    <h2>Why we use it</h2>
    <ul><li>To give you access to the Match Centre and keep it secure.</li>
      <li>To understand who uses the Match Centre, so we and the competition organisers can improve it.</li>
      <li>To send you news and updates, only if you ticked the box to receive them. You can stop these at any time.</li></ul>
    <p>We rely on your consent and on our legitimate interest in running a secure service. We do not sell your personal data.</p>
    <h2>Who we share it with</h2>
    <p>Our service providers, who host the Match Centre and send its emails (Amazon Web Services), under contracts that protect your data. We may share summary figures (not your email address) with competition organisers. We will disclose data where the law requires it.</p>
    <h2>Where it is stored</h2>
    <p>The Match Centre is currently hosted by Amazon Web Services in the United States. We intend to move it to a data centre in the UAE. When data is stored outside the UAE, we use providers with appropriate safeguards.</p>
    <h2>How long we keep it</h2>
    <p>While you use the Match Centre, and for up to 24 months after your last visit. After that we delete it, unless the law requires us to keep it.</p>
    <h2>Your rights</h2>
    <p>You can ask to see, correct or delete your data, or withdraw your consent, by contacting ${contact()}. <a href="/delete-data">How to have your data deleted</a>.</p>
    <h2>Cookies</h2>
    <p>We use one cookie to keep you signed in. It is needed for the Match Centre to work. We do not use advertising or tracking cookies.</p>
    <h2>Players and match information</h2>
    <p>Match pages show information supplied by clubs, schools and referees, such as team sheets, scores and cards. For youth competitions, player names may be shortened or hidden. Disciplinary reports are never published.</p>
    <h2>Staff accounts</h2>
    <p>League, club and school administrators, team managers and referee managers sign in with their email address and a password. We store their name, email address, roles, a scrambled (hashed) form of the password and when they last signed in, to give them access and keep the admin area secure.</p>
    <h2>Referee apps (phone and watch)</h2>
    <p>Referees sign in to the referee app with the email address and PIN their referee manager set up. The phone app and the Sport101 Ref watch apps (Apple Watch, Wear OS and Garmin) record the match: kick-off and time, scores, cards and replacements by shirt number, and the referee's notes. These are sent to the Match Centre to produce results and reports. Each watch gets a random device identifier when it is paired, so uploads can't be counted twice; it is not linked to the watch's serial number or any advertising identifier.</p>
    <ul><li><b>Referee fitness.</b> After full time the watch sends the referee's steps, distance and heart rate (lowest, highest and average) for that match. Only the referee and the referee managers can see them; they are never published.</li>
      <li><b>Location.</b> The Garmin app uses the watch's GPS during the match to measure distance, and saves the match as an activity in the referee's own Garmin Connect account (the referee can turn this off before kick-off). Only the total distance is sent to us, never the route or where the match was. The Apple and Wear OS apps do not use location.</li>
      <li>On Apple Watch, the referee's steps, distance and heart rate are read from Apple Health with their permission. Wear OS reads the watch's step counter and heart-rate sensor.</li>
      <li>The watch apps do not collect contacts, photos or audio. "Say number" uses the watch's own speech input; only the recognised number reaches the app.</li>
      <li>Matches a referee starts on the watch without a fixture are visible only to that referee and the referee managers. The watch deletes its copy after 30 days.</li>
      <li>Game plans, referee coach reviews and season development plans are visible only to the referee, the match officials and coaches concerned, and the referee managers.</li>
      <li><b>Referee appointments, rankings and coach ratings.</b> Officials' answers to appointments (accepted, or declined with a reason), the referee managers' weekly ranking of referees (seen by referee managers only), and the team coaches' ratings of the referee after a match (stars and written feedback; the referee sees the team's name, the referee managers also see who wrote it).</li>
      <li><b>World Rugby certificates.</b> Referees can upload their certificates (PDF or photo). The certificate is read on the referee's own phone or computer; the file, the qualification, the name on it and its dates are stored, and only the referee and the referee managers can open them. We email reminders before a certificate expires.</li>
      <li><b>Match Comms (voice).</b> For matches where the league switches voice on, the Sport101 Officials app uses the phone's microphone so the match officials can talk to each other. The referee's microphone is open during the match; assistant referees and the 4th official are heard only while they hold the talk button. On Android a "Match Comms" notification shows while voice runs, including with the screen locked. The voice is recorded with the match so incidents can be reviewed; only the referee managers and the league's competition staff can play the recordings, and they are never published. The app does not use the microphone at any other time.</li>
      <li>Referees can ask for their data to be corrected or deleted by contacting ${contact()}. Official match records may need to be kept by the competition organiser.</li></ul>
    <h2>Players' national IDs</h2>
    <p>Where a league requires it, players (or their parents) and club staff add the player's national ID card or passport. The card is photographed and read on that phone or computer: <b>the photo is not sent to us or kept</b>. We store only the document type and country, the ID number, the names and date of birth as printed, and the expiry date. They are visible to the player and their parents, the club's administrators and team managers (who see the number shortened), and the league administrators. We email the player and parents a month, a week and a day before the document expires, and on the day. Replaced documents are kept for the club's records; ask ${contact()} to delete them.</p>
    <h2>Under 18?</h2>
    <p>If you are under 18, please ask a parent or guardian before signing in.</p>
    <p class="note">See also our <a href="/terms">terms of use</a>.</p>
  </article>`);
}

// Linked from Google Play's Data safety form ("request that your data is deleted").
export function deleteDataPage() {
  return page('Delete your data', html`<article class="legal">
    <h1>Delete your data</h1><p class="note">Sport101 Officials, Sport101 Ref and the Sport101 Match Centre · run by ${OPERATOR}</p>
    <p>This page explains how officials, players, parents and other users of the Sport101 apps (Sport101 Officials on Android and iPhone, the Sport101 Ref watch apps) and the Match Centre at app.sport101.ae can ask for their data to be deleted.</p>
    <h2>How to ask</h2>
    <ol>
      <li>Email ${contact()} from the email address you use to sign in, with the subject <b>Delete my data</b>.</li>
      <li>Say which account it is (referee or official, staff, player or parent, viewer) and whether you want your whole account deleted or only some data (for example your fitness figures or Match Comms recordings).</li>
      <li>We confirm the request by email and complete it within 30 days. Your referee manager or club may be told that the account was closed.</li>
    </ol>
    <h2>What is deleted</h2>
    <ul>
      <li>Your sign-in (email, PIN or password) and profile: name, mobile number, home address and emirate.</li>
      <li>Referee fitness figures sent by the watch (steps, distance, heart rate).</li>
      <li>Match Comms voice recordings of you.</li>
      <li>Uploaded certificates and documents, availability, game plans, season plans and your answers to appointments.</li>
      <li>Unscheduled (watch-only) matches you recorded, and paired watches.</li>
    </ul>
    <h2>What is kept, and for how long</h2>
    <ul>
      <li><b>Official match records</b> (results, scores, cards and the match report) belong to the competition and are kept by its organiser for as long as the competition's records are kept. Your name may be replaced by "Former official".</li>
      <li><b>Disciplinary records</b> (card reports and hearings) are kept for as long as the competition's rules require, normally up to 6 years.</li>
      <li><b>Fees and payments</b> are kept for 5 years for accounting.</li>
      <li><b>Backups</b> are overwritten within 14 days.</li>
    </ul>
    <p class="note">See also the <a href="/privacy">privacy notice</a>.</p>
  </article>`);
}
