#!/usr/bin/env python3
"""Generates the public texting pages (sms/index.html, sms/terms.html, sms/privacy.html) with the site's own header and footer.
Run from the repo root:  python3 tools/build_sms.py"""
import re
import build

def rooted(s):
    """The pages live in /sms/, so the site header and footer links must start at the root."""
    return re.sub(r'(href|src)="(index\.html|contact\.html|terms\.html|privacy\.html|assets/)', r'\1="/\2', s)

def page(path, title, desc, body, scripts=''):
    url = build.SITE + '/sms/' + ('' if path == 'index.html' else path)
    extra = build.og(title, desc, 'home.jpg', url) + '<link rel="stylesheet" href="/css/style.css" />\n<link rel="stylesheet" href="sms.css" />'
    html = f'''<!DOCTYPE html>
<html lang="en">
<head>
{build.head(title, desc, extra)}
</head>
<body>

{re.sub(r'\s*<a [^>]*class="sms-cta">.*?</a>', '', rooted(build.NAV))}
{body}
{rooted(build.footer())}
{scripts}{build.chat_scripts().replace('src="js/', 'src="/js/')}<script src="/js/main.js"></script>
</body>
</html>
'''
    open('sms/' + path, 'w').write(html)

LANDING = '''<header class="sms-hero">
  <div class="container">
    <div>
      <h1>One text. Your whole list.</h1>
      <p>Send a message to everyone in your shul, organization or business at once, or to just a few people. It reaches smartphones and simple phones alike, with no app to install.</p>
      <div class="actions"><a class="btn" href="portal/#signup">Create an account</a><a class="btn-line" href="portal/#login">Sign in</a></div>
      <p class="fine" id="free"></p>
    </div>
    <div class="thread" aria-label="Example messages">
      <div class="bubble me">SHUL</div>
      <div class="bubble">Ahavas Torah: You joined Shul News. Reply STOP to end.</div>
      <div class="bubble">Ahavas Torah: Mincha moved to 6:15 tonight.</div>
      <div class="bubble">Ahavas Torah: Kiddush this Shabbos is sponsored by the Klein family. Mazel tov!</div>
      <small>An example with made-up names.</small>
    </div>
  </div>
</header>

<section class="band"><div class="container">
  <h2>How it works</h2>
  <div class="cols">
    <div><h3>Add your people</h3><p>Upload a spreadsheet or paste numbers, then sort them into groups. People can also join by texting your shortcode to <span data-number>our number</span>. You can send to single numbers too.</p></div>
    <div><h3>Write your message</h3><p>Write in English or Hebrew. The credit count updates as you type, so you know the cost before you press send. Add a picture if you like.</p></div>
    <div><h3>Send now or later</h3><p>Send right away or pick a day and time. Your history shows what went out and what did not.</p></div>
  </div>
</div></section>

<section class="band" id="by-text"><div class="container">
  <h2>Send from your phone</h2>
  <p>No computer needed. Choose up to three trusted numbers, and they can send by texting <span data-number>our number</span>.</p>
  <div class="cols">
    <div><h3>Text your message</h3><p>Send it from a trusted phone, just as you want people to get it. If you have more than one group, we ask which.</p></div>
    <div><h3>Check the cost</h3><p>We reply with how many credits it will use, including the texts back and forth.</p></div>
    <div><h3>Reply SEND</h3><p>It goes out. Reply NO to cancel, and nothing is charged.</p></div>
  </div>
  <p>Out of credits? Text TOPUP from a trusted phone to add more on your card on file. You confirm the amount and the card's last four digits first.</p>
</div></section>

<section class="band" id="forms"><div class="container">
  <h2>Forms by text</h2>
  <p>With your own number, ask questions one at a time and collect the answers: RSVPs, sponsorship requests, registrations. People start a form by texting your keyword, or you send it to them. Every question and answer uses credits.</p>
  <div class="actions"><a class="btn-line" href="portal/#forms">Set up a form</a></div>
</div></section>

<section class="band"><div class="container">
  <h2>Made for</h2>
  <div class="cols">
    <div><h3>Shuls</h3><p>Zmanim changes, shiurim, simchos, levayos and kiddush sponsors.</p></div>
    <div><h3>Organizations and schools</h3><p>Event reminders, closings, campaigns and volunteer calls.</p></div>
    <div><h3>Businesses</h3><p>Sales, new arrivals, appointment reminders and holiday hours.</p></div>
  </div>
</div></section>

<section class="band" id="pricing"><div class="container">
  <h2>Pricing</h2>
  <div id="plans"><p>Monthly plans, one-time packages and prepaid pay as you go. Sign up to see current prices.</p></div>
  <h3>Your own number</h3><p>Want to send from a number that is only yours, and use forms? It is $4.99 a month.</p>
  <div class="actions"><a class="btn-line" href="portal/#account">Request your own number</a></div>
</div></section>

<section class="band"><div class="container">
  <h2>Joining a list by text</h2>
  <p class="fine">By texting a group's shortcode to <span data-number>our number</span> you agree to receive recurring text messages from that group. Message frequency varies. Msg &amp; data rates may apply. Reply STOP to unsubscribe or HELP for help. See the <a class="text-link" href="terms.html">texting terms</a> and <a class="text-link" href="privacy.html">privacy policy</a>.</p>
</div></section>
'''

UPDATED = 'December 28, 2026'
def legal(title, sections):
    body = ''.join(f'<h2>{i}. {h}</h2>{b}' for i, (h, b) in enumerate(sections, 1))
    return f'<header class="page-hero"><div class="container"><h1>{title}</h1><p>Last updated {UPDATED}.</p></div></header>\n<section class="section"><div class="container"><div class="prose">{body}</div></div></section>\n'

def p(*t): return ''.join(f'<p>{x}</p>' for x in t)

TERMS = [
 ('The service', p('Everything Shul Texting ("we", "us") lets shuls, organizations, businesses and others send text messages to groups of people. By creating an account you agree to these terms and to our <a href="privacy.html">texting privacy policy</a>. You must be at least 18 and allowed to act for the organization you sign up.')),
 ('Sending by text', p('You may name up to three trusted phone numbers that can send messages by texting our number and confirming with SEND. You are responsible for who holds those phones and for everything sent from them. When a message is sent this way, the texts exchanged to send it (yours and our replies) also use credits. Nothing is charged for a message that is not sent.')),
 ('One shared number and shortcodes', p('Accounts send from one number that belongs to the service, unless they have their own. Every message begins with your organization\'s name. A shortcode (the word people text to join a group) can belong to only one group in the whole system, first come, first served. We may refuse, change or take back a shortcode, and the number itself may change.')),
 ('Permission to text people', p('You may only send to people who clearly agreed to get your messages. You are responsible for getting and keeping proof of that permission and for following the Telephone Consumer Protection Act, CTIA guidelines, carrier rules and any other law that applies. Do not upload bought, rented or scraped lists. STOP requests are honored automatically and you may not try to get around them.')),
 ('What you may not send', p('No spam, deception, phishing, unlawful, hateful or threatening content, adult content, gambling, firearms, tobacco, cannabis or other drugs, high-interest loans or debt schemes, or anything that carriers prohibit. We may review messages and may block, cancel or suspend without notice to protect the number and other users.')),
 ('Credits', p('One credit is one text part to one person: currently up to 153 characters in the basic English alphabet, or 67 characters with Hebrew, emoji or other characters (longer messages use more parts, and your organization name counts). A picture costs extra credits. The exact cost is shown while you write. Monthly plan credits expire at the end of each month and do not roll over. Package credits do not expire while your account is open. Credits have no cash value and cannot be transferred. Credits for messages our system could not hand off for sending are returned to your account.')),
 ('Payments, automatic charges and no refunds', p('Cards are stored and processed by Stripe; we never see the full card number.', '<strong>Monthly plans are subscriptions.</strong> You authorize us to charge your card today and again every month at the price you signed up for until you cancel. Cancelling stops future charges; your plan stays active until the end of the paid month.', '<strong>Pay as you go is prepaid:</strong> you add money (at least the minimum shown) and receive credits. If you turn on automatic top-up, you authorize us to charge your card when a message needs more credits than you have, including a message sent by text from your trusted numbers.', '<strong>All payments are final and non-refundable</strong>, including monthly fees, one-time packages, pay-as-you-go top-ups and unused credits, except where the law requires otherwise. If a charge fails we may retry it and stop sending until it is paid. Please contact us before disputing a charge.')),
 ('Top-ups', p('With an active monthly plan, once your monthly credits are used up (or are too few for a message) you may buy any monthly plan\'s credits one time as a top-up. A top-up is a single charge, not a new subscription, and does not change your plan. Unused top-up credits roll over to the next month only if your monthly plan is active then. If the plan ends for any reason, including cancellation or failed payment, unused top-up credits end with it and are not refunded. They cannot be used while a plan payment is failing.', '<strong>Top-ups by text:</strong> a trusted number may text TOPUP and buy a top-up (or, without a monthly plan, a one-time package) on the card on file, after replying with the exact amount and the card\'s last four digits. You authorize these charges and are responsible for who holds your trusted phones. You can turn this off in your account.')),
 ('Your own number', p('For $4.99 a month an account may have a sending number of its own. By requesting one you authorize us to charge your card on file when we set it up, and again every month until you cancel. Cancelling stops future charges and the number works until the paid month ends. Payments are non-refundable. If a charge keeps failing, the number and forms stop. The number is provided for your use of this service and does not become yours to move elsewhere; it may be changed or reassigned after you stop paying.')),
 ('Forms', p('Accounts with their own number may ask questions by text. You may send forms only to people who agreed to get your texts, and you may not use forms to collect card or bank numbers, passwords, Social Security numbers, health information or other sensitive data. Every text in a form, both the questions and the answers, uses your credits; if you run out, the form stops. People can reply EXIT to leave a form or STOP to end all messages. You are responsible for what you ask and how you use the answers.')),
 ('Calendar and times', p('Jewish dates, holidays and Torah readings in the calendar come from <a href="https://www.hebcal.com/">Hebcal.com</a> under the <a href="https://creativecommons.org/licenses/by/4.0/">Creative Commons Attribution 4.0</a> license. They are shown for convenience and may contain errors; do not rely on them for halachic decisions. A Jewish date begins the evening before the English date shown.', 'Messages are sent according to Eastern Time unless you choose another time zone in your account.')),
 ('Delivery', p('Carriers and phones decide what finally arrives. "Sent" means the message was handed to our sending provider. We do not promise delivery, timing or uninterrupted service. Do not rely on this service for emergencies or anything where a late or missing message could cause harm.')),
 ('Replies', p('Replies and other incoming texts are not shown to account holders, except answers given to an account\'s form, which that account holder sees together with the phone number. Our staff may read incoming texts to run the service, handle STOP and HELP requests, and prevent abuse.')),
 ('Your content and data', p('You keep ownership of your contacts and messages. You give us permission to store, process, review and use them, and information about how you use the service, to operate, secure, support, analyze and improve our services, as described in the privacy policy.')),
 ('Suspension and ending', p('You may stop using the service at any time. We may suspend or close an account that breaks these terms, fails to pay or puts the service at risk. No refund is owed in that case.')),
 ('Disclaimers and limits', p('The service is provided "as is", without warranties of any kind. To the fullest extent the law allows, we are not liable for indirect, incidental or consequential damages or lost profits or donations, and our total liability is limited to what you paid us in the three months before the claim.', 'You will defend and repay us for claims, fines and costs that come from your messages, your contact lists or your breaking these terms or the law.')),
 ('General', p('New York law governs these terms, and disputes are heard in the courts of New York. We may update these terms; continuing to use the service means you accept the new ones. Questions: <a href="mailto:everythingshul@gmail.com">everythingshul@gmail.com</a>.')),
]
PRIVACY = [
 ('What we collect', p('From account holders: name, organization, email, phone, password (stored only in scrambled form), the contacts and groups you add, the messages and pictures you send, credit and payment history, card details kept by Stripe (we see the brand, last four digits and expiry), and technical information such as IP address and time.', 'From people who get or send texts: mobile number, name if an account holder added it, the groups they are in, incoming texts, and STOP, START and HELP requests.', 'When you open the date picker, your browser loads the Jewish calendar directly from Hebcal.com, which receives your IP address and the month being shown.')),
 ('How we use it', p('To run the service, send messages, bill accounts, give support, keep the service safe, follow the law, understand how the service is used, improve it and build new features, and to tell account holders about our own products and services. We may use combined or de-identified information for any lawful purpose. By using the service you agree to these uses.')),
 ('Who we share it with', p('Companies that help us run the service (our texting provider and phone carriers, Stripe for payments, our hosting and email providers), authorities when the law requires it, and a successor if the business is sold or merged.', '<strong>We do not sell mobile numbers, and we do not share mobile numbers or text-message consent with other companies or affiliates for their marketing or promotional purposes.</strong>')),
 ('Who sees what', p('An account holder sees the contacts and groups in their own account, including people who joined by shortcode. Account holders do not see incoming texts, except the answers you give to their forms, which they see with your phone number and, if you are in their contacts, your name. Our staff can see account information and incoming and outgoing messages.')),
 ('Stopping messages', p('Reply STOP to end all messages from our number, STOP followed by a shortcode to leave one group, START to start again, or HELP for help. Msg &amp; data rates may apply. Message frequency varies.')),
 ('Keeping and deleting', p('We keep information while an account is open and as long as needed for records, disputes and the law. STOP requests are kept so they stay honored. Ask us to delete your information at <a href="mailto:everythingshul@gmail.com">everythingshul@gmail.com</a>.')),
 ('Security', p('We use reasonable safeguards, but no system is perfectly secure.')),
]

if __name__ == '__main__':
    page('index.html', 'Group Texting — Everything Shul', 'Mass texts for shuls, organizations and businesses. Upload contacts, make groups, let people join by shortcode, send now, schedule or repeat.', LANDING,
         '<script src="config.js"></script>\n<script src="api.js"></script>\n<script src="landing.js"></script>\n')
    page('terms.html', 'Texting Terms — Everything Shul', 'Terms for Everything Shul group texting.', legal('Texting Terms', TERMS))
    page('privacy.html', 'Texting Privacy — Everything Shul', 'How Everything Shul group texting uses information.', legal('Texting Privacy', PRIVACY))
