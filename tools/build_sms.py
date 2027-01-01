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
    <div><h3>Add your people</h3><p>Import the contacts straight from your iPhone, Android, flip phone or Google Contacts and tick who to include, or upload a spreadsheet or paste numbers. Sort them into groups. People can also join by texting your shortcode to <span data-number>our number</span>. You can send to single numbers too.</p></div>
    <div><h3>Write your message</h3><p>Write in English or Hebrew. The credit count updates as you type, so you know the cost before you press send. Add a picture if you like.</p></div>
    <div><h3>Send now or later</h3><p>Send right away or pick a day and time. Your Messages page shows what was sent, what is scheduled and your drafts.</p></div>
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
  <p>With your own number, ask questions one at a time and collect the answers: RSVPs, sponsorship requests, registrations. Offer numbered choices, or require an email, phone number, full name, date and more. People start a form by texting your keyword, or you send it to them. Describe your form in English, Hebrew or Yiddish and we build you a draft. You can get an email each time one is filled out. Every question and answer uses credits.</p>
  <div class="actions"><a class="btn-line" href="portal/#forms">Set up a form</a></div>
</div></section>

<section class="band" id="testing"><div class="container">
  <h2>Testing by text</h2>
  <p>For teachers with their own number. Students answer one question at a time, can go back, check all their answers and then submit. You mark each test, text the mark back, and save to PDF or Excel. Testing is a paid add-on.</p>
  <p id="testing-soon"><b>Coming soon.</b></p>
  <div class="actions" id="testing-go" hidden><a class="btn-line" href="portal/#tests">Set up a test</a></div>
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

MAIL = '<a href="mailto:everythingshul@gmail.com">everythingshul@gmail.com</a>'
def ul(*t): return '<ul>' + ''.join(f'<li>{x}</li>' for x in t) + '</ul>'

TERMS = [
 ('Agreement', p('These terms are a binding agreement between you and Everything Shul ("we", "us") for the texting service at everythingshul.com/sms (the "service"). By creating an account, using the service, or letting someone use it for you, you agree to these terms and to the <a href="privacy.html">texting privacy policy</a>. If you do not agree, do not use the service.', 'You must be at least 18, able to make a binding contract, and authorized to act for any organization or business you sign up. "You" includes that organization.')),
 ('Your account', p('Give accurate information and keep it current. Keep your password, your signed-in devices and your trusted phones secure. You are responsible for everything done through your account or from your trusted numbers, including charges. Tell us promptly at ' + MAIL + ' if you think someone else has access.')),
 ('The service and outside providers', p('The service lets you keep contact lists, send text and picture messages, schedule and repeat them, let people join lists by text, and, with your own number, ask questions by text.', '<strong>Messaging is handled by a third-party provider</strong> and by wireless carriers that we do not own or control. Your messages, recipients\' numbers and incoming texts pass through their systems. We also rely on other outside companies, including for payments, hosting, email and the Jewish calendar. Their outages, delays, filtering, rules and price changes can affect the service, and we may change providers at any time without notice. Carriers and our provider may require registration or information about you before your messages can be delivered, and may block or suspend traffic.')),
 ('Not HIPAA compliant; no sensitive information', p('<strong>The service is not HIPAA compliant.</strong> We do not sign business associate agreements, and text messages are not encrypted end to end. You may not send, collect or store protected health information through the service, whether in messages, contact lists, pictures or forms. If you are a covered entity or business associate under HIPAA, do not use the service for any such information.', 'You also may not send or collect payment card or bank account numbers, passwords or PINs, Social Security or other government identification numbers, biometric data, information about children under 13 (except as section on Testing allows), or other information that law treats as sensitive. The service is not designed or certified for any regulated data standard, including PCI DSS for card data sent by text.')),
 ('Permission to text people', p('You are the sender of your messages. Before texting anyone you must have their clear permission for the kind of messages you send, including prior express written consent where the law requires it (for example for marketing). Keep proof of each consent and give it to us when asked. Being a member, customer or donor is not by itself consent to every kind of message.', 'You must follow all laws and rules that apply to you, including the Telephone Consumer Protection Act, the CAN-SPAM Act where relevant, state telemarketing and texting laws (including calling-hour limits and do-not-call rules), CTIA guidelines and carrier requirements. Do not upload bought, rented, scraped or shared lists. Do not text a number you know has been reassigned.')),
 ('Stopping and joining', p('STOP requests are honored automatically. You may not override, evade or discourage them, and you must also honor requests to stop that reach you in any other reasonable way. People who text a group\'s shortcode agree to receive recurring messages from that group. Message and data rates may apply to them.')),
 ('What you may not do', ul('Send spam, scams, phishing, impersonation or misleading messages, or hide who is sending.', 'Send anything unlawful, defamatory, harassing, threatening, hateful or that invades privacy.', 'Send content about sex, violence, gambling, alcohol, firearms, tobacco, vaping, cannabis or other drugs, high-interest lending, debt relief or get-rich schemes, or anything else carriers prohibit.', 'Send content you do not have the right to use.', 'Send emergency alerts or anything where delay or failure could endanger life, health or property.', 'Get around limits, probe or disrupt the service, resell it without our written permission, or use it to build a competing service.') + p('We may review messages, pictures and forms, and may block, delay, refuse, cancel or remove them, or suspend an account, without notice, to protect people, our number, our provider or ourselves. We are not obligated to monitor and are not responsible for what you send.')),
 ('Shared number and shortcodes', p('Accounts send from one number that belongs to the service unless they have their own. Each message begins with your organization\'s name; with your own number you may leave it off, and must then still make clear who the message is from. A shortcode (the word people text to join a group) can belong to only one group on the shared number, first come, first served. We may refuse, change or take back a number or shortcode.')),
 ('Your own number', p('For $4.99 a month an account may have a sending number of its own. By requesting one and ticking the box, you authorize us to charge your card on file when we set it up and again every month until you cancel.', '<strong>If a charge for the number is declined, we try it once more a few minutes later. If that also fails, the number and forms stop right away</strong> and we email you; your messages then go from the shared number.', 'Cancel any time on your Account page; the number works until the paid month ends. The number is provided for use with this service only. You do not own it and may not be able to move it elsewhere. After it stops it may be released or given to someone else.')),
 ('Forms', p('Accounts with their own number may ask questions by text. Every question and answer uses your credits, and a form stops if your credits run out. You may send forms only to people who agreed to get your texts. You decide what to ask and are solely responsible for your questions and for how you collect, use, protect, share and delete the answers, including giving any notice or getting any consent the law requires. Format checks on answers (such as email or phone) check the shape only; we do not verify that any answer is true, complete or belongs to the person. Do not use forms for sensitive information (see the section on sensitive information), for voting or elections that must be secure, or for legally binding signatures.')),
 ('Testing', p('Testing is a paid feature for accounts with their own number. It is sold as a monthly plan (renews every month until cancelled), per student or per test, at the prices shown before you pay; questions and answers also use credits. By buying a monthly plan you authorize the monthly charge. If it is declined we try once more a few minutes later, and if that fails the plan stops. Payments are non-refundable.', 'You are responsible for your tests, your marks and any decision made from them. Answers are collected by ordinary text message, so we cannot confirm who typed them or prevent copying or outside help; do not rely on the service for high-stakes, certified or legally required examinations. Keep your own copy of results you need.', '<strong>Students under 18:</strong> you may text them, or collect their answers, only with the permission of a parent or guardian, or of their school where the law allows the school to give it, including any consent required under the Children\'s Online Privacy Protection Act for children under 13 and any student privacy law that applies to you. Keep proof of it.')),
 ('Sending by text', p('You may name up to three trusted phone numbers that can send messages by texting our number and confirming with SEND. Caller information on text messages can be falsified, and anyone holding a trusted phone can act for you. You accept that risk. When a message is sent this way, the texts exchanged to send it also use credits.')),
 ('Credits', p('One credit is one text part to one person: currently up to 153 characters in the basic English alphabet, or 67 with Hebrew, emoji or other characters. Longer messages use more parts, your organization name counts, and pictures cost extra. We add “Sent with everythingshul.com/sms” under the first message each person gets from you, and under replies from the shared number, only when it does not add a credit. We do not add it for accounts that buy one-time packages and have no monthly plan. The provider\'s counting rules may change. Monthly plan credits expire at the end of each billing month. Package and pay-as-you-go credits do not expire while your account is open. Credits have no cash value and cannot be sold or transferred. Credits for messages our system could not hand off are returned.')),
 ('Payments and automatic renewal', p('Cards are stored and processed by Stripe; we never see the full card number. Prices are shown before you pay. You authorize us to charge your saved card for what you buy and for the automatic charges you turn on.', '<strong>Monthly plans renew automatically</strong> every month at the price you signed up for until you cancel on your Billing page. Cancel before the renewal date to avoid the next charge. <strong>Pay as you go</strong> is prepaid; if you turn on automatic top-up, your card is charged when a message needs more credits than you have.', 'You are responsible for any taxes. We may change prices for future purchases; for a change to a renewing price we will give notice first. If a charge fails we may retry it and suspend the paid feature.')),
 ('Top-ups', p('With an active monthly plan, once your monthly credits are used up (or are too few for a message) you may buy any monthly plan\'s credits one time. A top-up is a single charge, not a new subscription. Unused top-up credits roll over to the next month only if your monthly plan is active then. If the plan ends for any reason, they end with it. They cannot be used while a plan payment is failing.', 'A trusted number may text TOPUP and buy a top-up (or, without a monthly plan, a one-time package) on the card on file, after replying with the exact amount and the card\'s last four digits. You authorize these charges. You can turn this off in your account.')),
 ('No refunds; billing disputes', p('<strong>All payments are final and non-refundable</strong>, including monthly fees, number fees, packages, top-ups and unused credits, except where the law requires otherwise. If you think a charge is wrong, write to ' + MAIL + ' within 30 days so we can look into it before you dispute it with your bank.')),
 ('Delivery', p('"Sent" means a message was handed to our provider, not that it arrived or was read. Messages may be delayed, filtered, duplicated, split or lost. Scheduled and repeating messages depend on our systems being available and may go late or not at all. We do not promise delivery, timing, or uninterrupted or error-free service. <strong>The service is not for emergencies</strong> and cannot reach 911 or other emergency services.')),
 ('Replies', p('An account with its own number sees every text sent to that number, and every message sent from it, as a chat for each person. On the shared number, replies and other incoming texts are not shown to account holders, except answers given to an account\'s form, which that account holder sees with the phone number. Our staff may read incoming and outgoing messages to run the service, handle STOP and HELP, support you, comply with law and prevent abuse. Do not expect messages to be private from us or our providers.')),
 ('Calendar and times', p('Jewish dates, holidays and Torah readings come from <a href="https://www.hebcal.com/">Hebcal.com</a> under the <a href="https://creativecommons.org/licenses/by/4.0/">Creative Commons Attribution 4.0</a> license. They may contain errors and are not for halachic decisions. A Jewish date begins the evening before the English date shown. Messages are sent according to Eastern Time unless you choose another time zone.')),
 ('Your content and our rights', p('You keep your rights in your contacts, messages, pictures and form answers. You give us and our providers permission to host, copy, send, process, review and use them, and information about your use, to operate, secure, support, analyze and improve our services and to comply with law, as described in the privacy policy. You promise you have the rights and permissions needed to do so.', 'The service, its software and our name and logo belong to us. If you send us ideas or suggestions, we may use them freely without owing you anything. To report content you believe infringes your rights, write to ' + MAIL + '.')),
 ('Suspension, ending and your data', p('You may stop at any time by cancelling your plan and number and asking us to close the account. We may suspend or end an account or the service, or any part of it, at any time, including for breaking these terms, non-payment, carrier or provider demands, legal risk or inactivity. No refund is owed where you broke these terms. After closing, we may delete your data; export what you need first. Parts of these terms that by nature should survive do so.')),
 ('Disclaimer of warranties', p('THE SERVICE IS PROVIDED "AS IS" AND "AS AVAILABLE". TO THE FULLEST EXTENT THE LAW ALLOWS, WE DISCLAIM ALL WARRANTIES, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, NON-INFRINGEMENT, ACCURACY AND ANY WARRANTY THAT USING THE SERVICE WILL MAKE YOU COMPLY WITH ANY LAW.')),
 ('Limit of liability', p('TO THE FULLEST EXTENT THE LAW ALLOWS, WE AND OUR PROVIDERS ARE NOT LIABLE FOR INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY OR PUNITIVE DAMAGES, OR FOR LOST PROFITS, DONATIONS, GOODWILL OR DATA, OR FOR MESSAGES NOT DELIVERED OR DELIVERED LATE, EVEN IF TOLD SUCH DAMAGE WAS POSSIBLE. OUR TOTAL LIABILITY FOR ALL CLAIMS ABOUT THE SERVICE IS LIMITED TO THE AMOUNT YOU PAID US FOR IT IN THE THREE MONTHS BEFORE THE CLAIM AROSE, OR $100 IF THAT IS MORE. Some places do not allow some limits, so they may not all apply to you.')),
 ('Indemnity', p('You will defend, indemnify and hold harmless us, our people and our providers from claims, losses, fines, penalties and costs, including reasonable legal fees, arising from your messages, forms, contact lists, consent practices, use of answers, your organization, your breaking these terms or the law, or use of your account or trusted phones.')),
 ('Disputes', p('Write to us first and give us 30 days to try to settle any dispute. New York law governs, without regard to conflict-of-law rules. Disputes not settled are heard only in the state or federal courts located in New York, and you and we accept those courts. TO THE EXTENT THE LAW ALLOWS, YOU AND WE WAIVE TRIAL BY JURY AND AGREE TO BRING CLAIMS ONLY INDIVIDUALLY, NOT AS PART OF A CLASS OR REPRESENTATIVE ACTION. Any claim must be brought within one year after it arises, unless the law does not allow that limit.')),
 ('General', p('We may update these terms by posting a new version with a new date; using the service after that means you accept it. You agree to receive notices electronically, by email or in your account. You may not transfer this agreement without our consent; we may transfer it. We are not liable for failures caused by events beyond our reasonable control. If part of these terms cannot be enforced, the rest stays in effect. Not enforcing a term does not waive it. These terms and the privacy policy are the whole agreement about the service.', 'Questions and notices: ' + MAIL + '.')),
]
PRIVACY = [
 ('Scope', p('This policy covers the Everything Shul texting service at everythingshul.com/sms: its website, customer portal and text messages. It applies to account holders and to people who receive or send texts through the service.', 'When an account holder adds you to a list, texts you or asks you questions, that account holder decides why and how your information is used; we handle it for them as a service provider and also for the purposes below. Contact the sender about their practices.')),
 ('Information we collect', ul('<strong>Account:</strong> name, organization, email, phone, password (stored only as a salted hash), time zone, settings, and the version of the terms you accepted with time and IP address.', '<strong>Contacts and messages:</strong> contact names and numbers, groups, messages, pictures, schedules, forms, tests, answers, marks and history.', '<strong>People who text or are texted:</strong> mobile number, name if the account holder has it, groups, incoming texts and pictures, form answers, and STOP, START, HELP and delivery records.', '<strong>Payments:</strong> purchases and credit history. Stripe collects and keeps card details; we see the brand, last four digits and expiry.', '<strong>Technical:</strong> IP address, times, browser requests and security logs. The portal keeps you signed in using your browser\'s local storage. The site chat assistant keeps its conversation in your browser and receives what you type into it. Its answers, and drafts of forms you ask AI to write, are produced by Anthropic (Claude), which receives what you type for that purpose.', '<strong>Messages to us:</strong> support emails, number requests and feature ideas.')),
 ('How we use it', p('To provide the service, send and receive messages, show form answers to the account that asked, bill accounts, give support, send service emails, keep the service secure, prevent spam and fraud, meet legal and carrier requirements, understand and improve the service, build new features, and tell account holders about our own products and services (you can ask us to stop those). We may use combined or de-identified information for any lawful purpose.')),
 ('Who we share it with', ul('Our third-party messaging provider and wireless carriers, to deliver and receive texts.', 'Stripe (payments), our hosting, database and email providers, and others who work for us.', 'The account holder, as described below.', 'Authorities or others when required by law, legal process, or to protect rights, safety and the service.', 'A buyer or successor if the business or service is sold, merged or reorganized.') + p('<strong>We do not sell mobile numbers or personal information, and we do not share mobile numbers or text-message consent with third parties or affiliates for their marketing or promotional purposes.</strong> Sharing with the providers above is only so they can run the service.')),
 ('Who sees what', p('An account holder sees their own contacts and groups, including people who joined by shortcode. An account with its own number sees the texts you send to that number. Otherwise account holders do not see incoming texts, except answers to their forms, which they see with your phone number and, if you are in their contacts, your name. Our staff can see account information and incoming and outgoing messages.')),
 ('Health and other sensitive information', p('<strong>The service is not HIPAA compliant</strong> and is not meant for health information, payment card or bank numbers, government ID numbers, passwords or other sensitive data. Please do not send such information by text or in a form. Ordinary text messaging is not encrypted end to end and can be seen by carriers, providers and anyone with access to the phone.')),
 ('Your choices and rights', p('Reply STOP to end all messages from that number, STOP followed by a shortcode to leave one group, START to start again, HELP for help, or EXIT to leave a form. Msg &amp; data rates may apply. Message frequency varies.', 'You may ask to see, correct, export or delete personal information about you, or object to a use of it, by writing to ' + MAIL + '. We may need to confirm it is you, and may keep what the law or legitimate needs require. Residents of some states have additional rights, including to appeal a refusal and not to be treated differently for using their rights; write to the same address. If your information belongs to an account holder\'s list or form, we may pass your request to them.')),
 ('How long we keep it', p('We keep information while an account is open and as long afterwards as needed for records, billing, disputes, security and the law. STOP requests are kept so they stay honored. Copies may remain for a time in backups and with providers.')),
 ('Security', p('We use reasonable safeguards, but no system or text message is completely secure, and we cannot guarantee security.')),
 ('Children and location', p('Accounts are for adults and the website is not directed to children. Teachers and schools may use testing with students only with the parent or school permission the law requires; the names, numbers, answers and marks collected are used to run the test for that teacher or school, not to market to students. A parent may ask to see or delete a child\'s information at the address below. Otherwise account holders may not use the service to collect information from children under 13. The service is meant for US and Canada numbers and is run from the United States; information is processed there and wherever our providers operate.')),
 ('Changes and contact', p('We may update this policy by posting a new version with a new date. Questions and requests: ' + MAIL + '.')),
]

if __name__ == '__main__':
    page('index.html', 'Group Texting — Everything Shul', 'Mass texts for shuls, organizations and businesses. Upload contacts, make groups, let people join by shortcode, send now, schedule or repeat.', LANDING,
         '<script src="config.js"></script>\n<script src="api.js"></script>\n<script src="landing.js"></script>\n')
    page('terms.html', 'Texting Terms — Everything Shul', 'Terms for Everything Shul group texting.', legal('Texting Terms', TERMS))
    page('privacy.html', 'Texting Privacy — Everything Shul', 'How Everything Shul group texting uses information.', legal('Texting Privacy', PRIVACY))
