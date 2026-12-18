/**
 * Spiral NY's automations: what HighLevel's workflows did, rebuilt (wording copied from what
 * HighLevel actually sent, with its gaps fixed: "Hi, !" and "See you in the meeting: !" now fall
 * back to words), plus the follow-ups the Plan of Action asks for. Each one starts Off; Marcel
 * approves the wording, then it goes to Test (beside HighLevel) and then On.
 *
 * Synced into the database on start (lib/automations/engine.ts syncLibrary): a change here
 * publishes a new version; runs already going keep the version they started on.
 */
import type { AutomationSpec } from "./engine";

const SIGN_OFF = "Warmest regards,\nSophia Lewis\nRecruitment Specialist, SPiRALNY";
const SUPPORT =
  "We look forward to supporting your growth and helping you get started successfully. Please feel free to schedule your onboarding/orientation with our Agent Support Gene Rose Ramos at 917-397-6356 or via email [support@spiralny.com](mailto:support@spiralny.com).";
const BROKER_LICENSE =
  "As you begin your application through the New York State eAccess system to become a Licensed Real Estate Salesperson, you will be asked to enter your sponsoring broker's license number. Please use the following: Broker License Number: 10491208776\n\nIf you already have a New York State Real Estate license, we will associate you immediately.";
const EACCESS = "The next step is to go to your eAccess account:\n✔ Apply for your initial salesperson license.\n✔ You will need our license number: 10491208776.\n✔ Please confirm once it is finished.";
const PROFILES =
  "Create and submit your professional profile on the following platforms:\n✔ StreetEasy\n✔ Zillow\n✔ LinkedIn\n✔ Instagram\n✔ TikTok\n✔ Facebook\nOnce you have created the profiles, connect with us!";
const ACCESS =
  "Once you have completed the previous steps, you will be able to access:\n✔ Your personalized SPiRALNY Workspace\n✔ Access to SPiRALNY Cloud for seamless transactions\n✔ Essential tools and resources tailored for top-performing agents\nAt this point, you will have received an email with your Access!";
const CLOUD = "[Click Here to Access the SPiRALNY Cloud](https://spiralny.com/spiralny-cloud/)";
const ACTIVATE =
  "First Step\n🌟 Activate Your SPiRALNY Account\nTo get started, simply click below to set up your exclusive SPiRALNY Workspace and gain access to SPiRALNY Cloud, our powerful platform designed to streamline your workflow and enhance your productivity.";

/**
 * The 90% and 100% plans (HighLevel's "Welcome Agent Email"). Since March 2026 HighLevel sends this
 * one text to every commission sign-up, licensed or not: the eAccess steps first, then "we will
 * associate you immediately" for anyone who already has a license.
 */
const WELCOME_COMMISSION = [
  "👋 Welcome to SPiRALNY, {{first_name|there}}!",
  BROKER_LICENSE,
  ACTIVATE,
  "[Click Here to Create Your SPiRALNY Account]({{onboarding_link}})",
  `Step Two\n${EACCESS}`,
  `Step Three\n${PROFILES}`,
  `Last Step\n${ACCESS}`,
  CLOUD,
  "Should you have any questions or need assistance during your setup, our team is here to support you every step of the way.",
  SUPPORT,
  "Welcome to a brokerage designed for you. Welcome to SPiRALNY.",
  SIGN_OFF,
].join("\n\n");

/** Referral Agent (HighLevel's "Referral Agent Email"). */
const WELCOME_REFERRAL = [
  "👋 Welcome to SPiRALNY, {{first_name|there}}!",
  BROKER_LICENSE,
  ACTIVATE,
  "[Click Here to Create Your SPiRALNY Cloud Account]({{onboarding_link}})",
  `Step Two\n${EACCESS}`,
  `Step Three\n${PROFILES}`,
  `Last Step\n${ACCESS}`,
  CLOUD,
  "Should you have any questions or need assistance during your setup, our team is here to support you every step of the way.",
  SUPPORT,
  "Welcome to a brokerage designed for you. Welcome to SPiRALNY.",
  SIGN_OFF,
].join("\n\n");

/** Park Your License (HighLevel's "Parking License Email"). */
const WELCOME_PARK = [
  "👋 Welcome to SPiRALNY, {{first_name|there}}!",
  BROKER_LICENSE,
  EACCESS,
  "[Click Here to Create Your SPiRALNY Profile]({{onboarding_link}})",
  "Should you have any questions or need assistance during your setup, our team is here to support you every step of the way.",
  SUPPORT,
  "Welcome to a brokerage designed for you. Welcome to SPiRALNY.",
  SIGN_OFF,
].join("\n\n");

const APPT_FOOTNOTE =
  "📅 Looking forward to welcoming you aboard!\nWe're looking forward to talking with you soon. Get ready for a seamless experience—let us know if you have any questions.";

const NOT_INTERESTED = [
  {
    subject: "What would it take to make a change?",
    body: "Hey {{first_name|there}},\n\nNo sales pitch here — just a genuine question:\nWhat would need to happen for you to consider switching brokerages?\n\nFor some agents, it's burnout.\nFor others, it's a commission check that just feels… off.\n\nAnd sometimes, it's just knowing there's something better out there.\n\nIf you ever want to talk through your options — even casually — we're around.\n\nSPiRALNY was built for agents ready to keep more of what they earn and get the tools to grow.\n\nNo pressure. Just here if you need us.\n– The SPiRALNY Team\n\n[Book a Call](https://spiralny.com/contact/)",
  },
  {
    subject: "Still here when you're ready",
    body: "Hey {{first_name|there}},\n\nWe haven't heard back — and that's totally okay.\nSometimes it's not the right time.\n\nSometimes life gets loud.\n\nSometimes you just need space to figure things out.\n\nBut just in case no one's told you lately —\nYou deserve to keep more of what you earn.\n\nIf SPiRALNY ever feels like the next right move,\nwe'll be right here.\n\nWishing you all the success in the world, always.\n\n— Team SPiRALNY",
  },
  {
    subject: "What's new at SPiRALNY?",
    body: "Hey {{first_name|there}},\n\nWe've been building behind the scenes — and things are moving fast.\n\nHere's what's new at SPiRALNY:\n✔️ A smoother, faster onboarding experience\n✔️ Weekly agent success calls with real strategies\n✔️ More tools in your personal Spiral Cloud\n✔️ And yes — our community is growing, fast\n\nIf the timing wasn't right before, no worries.\n\nBut if things are shifting…\n\nWe're here when you're ready.\n— Team SPiRALNY",
  },
  {
    subject: "This tool helps our agents move faster",
    body: "Hey {{first_name|there}},\n\nKeeping 100% of your commission is great —\nBut what if you could also close more deals, faster?\n\nThat's what SPiRALNY's built-in agent toolkit is for.\n✅ AI tools\n✅ Ready-to-use scripts\n✅ Training & templates\n✅ Done-for-you marketing\n\nIt's everything you need to move faster and sell smarter — all in one place.\n\nMost agents don't even know this exists.\n\nBut now you do.\n\n[Sign Up Today](https://spiralny.com/careers/)",
  },
  {
    subject: "100% commission isn't for everyone… but",
    body: "Hey {{first_name|there}},\n\nReal talk — SPiRALNY isn't for everyone.\n\nIt's for agents who are done settling.\nDone with tiny splits.\nDone giving away control just to “fit in.”\nIt's for agents who want to build wealth, not just collect checks.\n\nIf that sounds like you — or who you're becoming — good news:\nThere's a better way.\n\nWe're just a reply away when the time's right.\n\n[Learn More](https://spiralny.com/100-commission-brokerage/)",
  },
];

// ---- A new agent's agreement and W-9 (asked for by Spiral NY, 2026-12-15) ----------------------

/**
 * Each plan's documents: one PDF each, as Spiral NY sent them (uploaded in the automation's Details, Files).
 * `tag` is the welcome tag that means that plan (PLAN_TAGS below).
 */
const AGENT_DOCUMENTS = [
  { id: "park", plan: "Park Your License", tag: "park license", file: "SPiRALNY Park Your License agreement and W-9", docs: ["Your Park Your License agreement", "Form W-9"] },
  { id: "referral", plan: "Referral", tag: "referral agent", file: "SPiRALNY Referral Agent agreement and W-9", docs: ["Your Referral Agent agreement", "Form W-9"] },
  // The 100% and 90% plans, and anyone whose plan isn't known (as the welcome email does).
  { id: "ica", plan: null, tag: null, file: "SPiRALNY Independent Contractor Agreement, W-9 and onboarding form", docs: ["Your Independent Contractor Agreement", "Form W-9", "The onboarding form"] },
] as const;
/**
 * Who else gets them (Spiral NY, 2026-12-16: "agents who sign up on the website and agents who got tagged
 * with the Welcome email"): the tags HighLevel's “Welcome New Agent & PL&R Tag” workflow starts on, in
 * HighLevel's spelling (any spelling matches). Not "spiralny agent": that tag sends no welcome.
 */
export const WELCOME_TAGS = ["welcome new agent", "welcome new agent no licence", "referral agent", "park license", "successful licensing asociation"];
export const DOCUMENTS_RECEIVED = "Documents received";
/** Where the signed copies go back (Spiral NY, 2026-12-16: both, to keep a record of every contract): the emails' Reply-To. */
export const DOCUMENTS_BACK_TO = ["info@spiralny.com", "support@spiralny.com"];
/**
 * The number the emails give for questions (Spiral NY, 2026-12-16: "on the email, the contact number should be
 * (917) 397-6356", Agent Support's). The PDFs stay as they are, with their own footer number.
 */
export const DOCUMENTS_PHONE = "(917) 397-6356";
const DOCS_SIGN_OFF = "Warmest regards,\nSPiRALNY";
const docWords = (docs: readonly string[]) => (docs.length > 2 ? "agreement, W-9 and onboarding form" : "agreement and W-9");

const DOCUMENT_EMAILS = {
  first: (d: (typeof AGENT_DOCUMENTS)[number]) => ({
    subject: "Your SPiRALNY agreement and W-9",
    body: [
      "Hi {{first_name|there}},",
      `Welcome to SPiRALNY! To finish setting you up, please complete and sign the documents attached:\n${d.docs.map((x) => `• ${x}`).join("\n")}`,
      "You can fill them in on screen in any PDF app, or print, sign and scan them. When they're done, reply to this email with the signed copies attached: your reply goes to info@spiralny.com and support@spiralny.com.",
      `Questions? Just reply to this email or call us at ${DOCUMENTS_PHONE}.`,
      DOCS_SIGN_OFF,
    ].join("\n\n"),
  }),
  reminder: (d: (typeof AGENT_DOCUMENTS)[number]) => ({
    subject: "Reminder: your SPiRALNY agreement and W-9",
    body: [
      "Hi {{first_name|there}},",
      `Just a reminder: we haven't received your signed ${docWords(d.docs)} yet. They're attached again here, so everything is in one place.`,
      `Once they're signed, reply to this email with the copies attached and we'll take it from there. Questions? Just reply to this email or call us at ${DOCUMENTS_PHONE}.`,
      DOCS_SIGN_OFF,
    ].join("\n\n"),
  }),
  last: (d: (typeof AGENT_DOCUMENTS)[number]) => ({
    subject: "Last reminder: your SPiRALNY agreement and W-9",
    body: [
      "Hi {{first_name|there}},",
      `We still need your signed ${docWords(d.docs)} to finish setting you up at SPiRALNY. They're attached once more.`,
      `Reply to this email with the signed copies attached. If anything is holding you up, just reply or call us at ${DOCUMENTS_PHONE}. We're happy to help.`,
      DOCS_SIGN_OFF,
    ].join("\n\n"),
  }),
};

/**
 * The welcome tags that say which documents themselves, as HighLevel's welcome email follows the tag: "park
 * license" and "referral agent" that plan's, "welcome new agent" (and "… no licence", the 90% and 100% plans
 * HighLevel's Stripe Zap tags) the Independent Contractor Agreement. When one of them started it, the tag
 * decides, whatever plan is on file (an old sign-up's plan may be out of date).
 */
const PLAN_TAGS = ["park license", "referral agent", "welcome new agent", "welcome new agent no licence"];

/**
 * One round of the documents email, its words and files chosen by what started it: a sign-up by its plan
 * (Park Your License, Referral, else the agreement for 100% and 90%); a tag in PLAN_TAGS by that tag; any
 * other way in ("successful licensing asociation") by the plan on file, else the agreement. Only the tag
 * that started it counts, never an old one.
 */
function documentsByPlan(round: keyof typeof DOCUMENT_EMAILS, maxLateMinutes: number) {
  const [park, referral, ica] = AGENT_DOCUMENTS;
  const email = (d: (typeof AGENT_DOCUMENTS)[number]) => ({
    id: `${round}_${d.id}`,
    type: "email" as const,
    ...DOCUMENT_EMAILS[round](d),
    maxLateMinutes,
    attachments: [d.id],
    replyTo: DOCUMENTS_BACK_TO,
  });
  const isPlan = (d: typeof park | typeof referral) => ({
    any: [
      { contextIs: { key: "tag", equals: d.tag } },
      { all: [{ planIs: [d.plan] }, { not: { contextIs: { key: "tag", equals: PLAN_TAGS.filter((t) => t !== d.tag) } } }] },
    ],
  });
  return {
    id: `${round}_by_plan`,
    type: "if" as const,
    when: isPlan(park),
    then: [email(park)],
    else: [{ id: `${round}_is_referral`, type: "if" as const, when: isPlan(referral), then: [email(referral)], else: [email(ica)] }],
  };
}

const SPECS: AutomationSpec[] = [
  {
    key: "signup_welcome",
    name: "Welcome email after a website sign-up",
    description:
      "When someone finishes a sign-up form on spiralny.com, they get the welcome email for their plan, once. Replaces HighLevel's “Welcome New Agent & PL&R Tag” workflow (which Zapier triggered from the same forms).",
    definition: {
      trigger: { event: "form.submitted", match: { entryType: "complete", formKind: "signup" } },
      exits: ["removed", "opted_out"],
      oncePerPerson: true,
      steps: [
        {
          id: "by_plan",
          type: "if",
          when: { planIs: ["Park Your License"] },
          then: [{ id: "park", type: "email", subject: "✅ Welcome to SPiRALNY", body: WELCOME_PARK, maxLateMinutes: 2880 }],
          else: [
            {
              id: "is_referral",
              type: "if",
              when: { planIs: ["Referral"] },
              then: [{ id: "referral", type: "email", subject: "✅ Welcome to SPiRALNY", body: WELCOME_REFERRAL, maxLateMinutes: 2880 }],
              else: [{ id: "welcome", type: "email", subject: "✅ Welcome to SPiRALNY – Unlock Your Exclusive Access", body: WELCOME_COMMISSION, maxLateMinutes: 2880 }],
            },
          ],
        },
      ],
    },
  },
  {
    key: "agent_documents",
    name: "Agreement and W-9 after a sign-up",
    description:
      "15 minutes after someone finishes a sign-up form, or is given a welcome tag (welcome new agent, welcome new agent no licence, referral agent, park license or successful licensing association), they get their plan's agreement and W-9 as PDFs from info@, once, with reminders at 3 and 7 days and a task for the team at 10 days. Their replies, with the signed copies, go to info@ and support@. It's done the moment the team adds the tag “Documents received” to them. Upload the three PDFs in Details, Files before switching it on.",
    definition: {
      trigger: { event: "form.submitted", match: { entryType: "complete", formKind: "signup" } },
      // Or a welcome tag: added by the team, or by a Zap once they point here (an import never starts it).
      also: [{ event: "tag.added", match: { tag: WELCOME_TAGS } }],
      // A reply doesn't stop it (it may be a question): the team marks the documents received.
      exits: ["removed", "opted_out"],
      // Tagging them ends it at once (and every step checks for it first), and "Who's been through it" says who.
      goal: { tag: DOCUMENTS_RECEIVED, reached: "Sent the documents back", notReached: "Nothing back after 10 days" },
      oncePerPerson: true,
      files: AGENT_DOCUMENTS.map((d) => ({ key: d.id, label: d.file })),
      steps: [
        { id: "wait_first", type: "wait", minutes: 15 },
        documentsByPlan("first", 2880),
        { id: "wait_3", type: "wait", days: 3, at: "10:00" },
        documentsByPlan("reminder", 1440),
        { id: "wait_7", type: "wait", days: 4, at: "10:00" },
        documentsByPlan("last", 1440),
        { id: "wait_10", type: "wait", days: 3, at: "10:00" },
        { id: "follow_up", type: "task", title: "Agreement and W-9 not back after 10 days: follow up", dueInDays: 0 },
      ],
    },
  },
  {
    key: "unfinished_signup",
    name: "Reminder after an unfinished sign-up",
    description:
      "Two hours after someone starts a sign-up form on spiralny.com without finishing it, they get “You're Almost There!”, unless they finished, replied or opted out in the meantime. Replaces HighLevel's “Lead Abandoned” workflow (which a Google Sheet and Zapier fed).",
    definition: {
      trigger: { event: "form.submitted", match: { entryType: "abandoned", formKind: "signup" } },
      exits: ["signed", "replied", "removed", "opted_out", "agent"],
      steps: [
        { id: "wait", type: "wait", hours: 2 },
        {
          id: "almost",
          type: "email",
          subject: "✅ You're Almost There!",
          body: [
            "👋 Hi, {{first_name|there}}!",
            "It looks like you recently started the registration process with SPiRALNY but didn't get a chance to finish.",
            "Your {{plan|SPiRALNY}} sign-up is still waiting for you. If you have any questions or need assistance completing your registration, we're happy to help.",
            "Whenever you're ready, you can pick up right where you left off.",
            // Back to the page they started on (any of the city pages), else the 100% page.
            "[Complete your registration and get started with SPiRALNY today]({{form_page|https://spiralny.com/100-commission-brokerage/}})",
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 1440,
        },
      ],
    },
  },
  {
    key: "benefits_100",
    name: "“100% benefits” email",
    description:
      "When someone is tagged “100% benefits” (a 100% commission meeting booked through Calendly or Cal.com), they get the “Keep More of What You Earn” email a minute later, and the tag “2025 campaign” the next day. Replaces HighLevel's “100% Commision : Update” workflow.",
    definition: {
      trigger: { event: "tag.added", match: { tag: "100% benefits" } },
      exits: ["removed", "opted_out"],
      oncePerPerson: true,
      steps: [
        { id: "pause", type: "wait", minutes: 1 },
        {
          id: "benefits",
          type: "email",
          subject: "Keep More of What You Earn with SPiRALNY! 💰",
          body: [
            "👋 Hi {{first_name|there}},",
            "Success in real estate isn't just about closing deals—it's about keeping more of what you earn and having the right tools and support to grow your business.",
            "At SPiRALNY, we've built a brokerage designed for agents who want more freedom, more earnings, and more opportunities.",
            "Here's what makes us different:\n✅ 100% Commission, No Splits – Keep every dollar you earn.\n✅ Powerful Marketing Tools – Get high-quality listing materials, digital advertising support, and more.\n✅ Expert Mentorship & Support – Access guidance from industry professionals to help you close more deals.",
            "[Sign Up Now](https://spiralny.com/100-commission-brokerage/)",
            "And with our 2025 Jumpstart Special, getting started is easier than ever:\nPremium (90% Commission Association) – Get 1 FREE month\nPlatinum (100% Commission Association) – Get 2 FREE months",
            "📅 Don't miss out on this limited-time offer!\nThis is your chance to join a brokerage that truly puts agents first.",
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 1440,
        },
        { id: "next_day", type: "wait", days: 1 },
        { id: "campaign_tag", type: "add_tag", tag: "2025 campaign" },
      ],
    },
  },
  {
    key: "ce_coupon",
    name: "CE course coupon email",
    description: "When someone is tagged “ce course coupon code”, they get the 22.5-hour CE course coupon email. Replaces HighLevel's “CE Course Coupon Code” workflow.",
    definition: {
      trigger: { event: "tag.added", match: { tag: "ce course coupon code" } },
      exits: ["removed", "opted_out"],
      oncePerPerson: true,
      steps: [
        {
          id: "coupon",
          type: "email",
          subject: "✅ Your Exclusive SPiRALNY 22.5-Hour CE Course & Coupon Code",
          body: [
            "👋 Hi, {{first_name|there}}!",
            "As part of your benefits with SPiRALNY, we're pleased to provide you with exclusive access to the 22.5-Hour Continuing Education (CE) Course.",
            "Please find your exclusive coupon code below, which you can use when registering for the course: CE22-SPiRALNY",
            "Use the coupon here: [Corofy's learning platform](https://corofy.getlearnworlds.com/course/new-york-225-hour-continuing-education)",
            "Please complete your CE course before your license renewal deadline to ensure your real estate license remains active and in good standing.",
            "If you have any questions or need assistance with registration, please don't hesitate to reach out to our support team.",
            SUPPORT,
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 2880,
        },
      ],
    },
  },
  {
    key: "licensing_association_welcome",
    name: "Welcome after a license is associated",
    description:
      "When someone is tagged “successful licensing asociation” (HighLevel's spelling; “association” works too), their license is now with SPiRALNY: they move to Signed and get the welcome email. Replaces that part of HighLevel's “Welcome New Agent & PL&R Tag” workflow.",
    definition: {
      trigger: { event: "tag.added", match: { tag: "successful licensing asociation" } },
      exits: ["removed", "opted_out"],
      oncePerPerson: true,
      steps: [
        // Spiral NY's rule (2026-12-08): this tag means an agent, so the card goes to Signed first.
        { id: "signed", type: "stage", to: "signed" },
        {
          id: "associated",
          type: "email",
          subject: "✅ Welcome to SPiRALNY – Successful Licensing Association",
          body: [
            "👋 Hi, {{first_name|there}}!",
            "We are excited to officially welcome you to SPiRALNY. Your license has now been successfully associated with our brokerage.",
            SUPPORT,
            "If you have any questions at all, please do not hesitate to reach out. We are excited to have you onboard and look forward to working together.",
            "Welcome again to the team.",
            "Best regards,\nSPiRALNY",
          ].join("\n\n"),
          maxLateMinutes: 2880,
        },
      ],
    },
  },
  {
    key: "appointment_reminders",
    name: "Appointment confirmation and reminders",
    description:
      "When a meeting with Marcel is booked, the lead gets a confirmation email and text, then a reminder email and text an hour before and five minutes before, and the tag “2025 campaign” the day after. Agents don't get these. Replaces HighLevel's “SPiRALNY Appointment Confirmation + Reminders” workflow.",
    definition: {
      trigger: { event: "appointment.booked", when: { kindIs: "lead" } },
      exits: ["removed", "opted_out"],
      subjectKey: "appointmentId",
      steps: [
        {
          id: "confirm_email",
          type: "email",
          subject: "✅ Appointment Confirmed – See You Soon!",
          body: [
            "Hi {{first_name|there}},",
            "Your appointment with our broker, Marcel Bellucci, has been confirmed for {{appointment_date}} at {{appointment_time}}.",
            "Let us know if you have any questions in the meantime 👍",
            "When it's time, please join here: {{appointment_place|we'll send you the meeting link before we start}}",
            "[Discover More](https://spiralny.com/100-commission-brokerage/)",
            APPT_FOOTNOTE,
            SUPPORT,
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 60,
        },
        {
          id: "confirm_text",
          type: "text",
          body: "Hi {{first_name|there}}, this is Marcel Bellucci with SPiRALNY. Looking forward to our appointment on {{appointment_date}} at {{appointment_time}}! We'll go over quality leads, our virtual dashboard, and our special commission structure. See you in the meeting: {{appointment_place|the link is in your email}}. Reply STOP to unsubscribe.",
          maxLateMinutes: 60,
          quietHours: "defer",
        },
        { id: "hour_before", type: "before_appointment", minutes: 60 },
        {
          id: "hour_email",
          type: "email",
          subject: "⏳ Your Appointment is in 1 Hour!",
          body: [
            "Hi {{first_name|there}},",
            "Your appointment is in 1 hour at {{appointment_time}}. When it's time, please join here: {{appointment_place|the link is in your confirmation email}}.",
            "Before we begin, we'd love to introduce you to our 100% commission model and how it can benefit you:",
            "[Discover More](https://spiralny.com/100-commission-brokerage/)",
            "SPiRALNY is redefining what it means to be a real estate professional in New York with our 100% Commission Brokerage model:\n✅ Keep 100% of Your Commissions: Every hard-earned dollar stays with you.\n✅ Comprehensive Support: Enjoy training, mentorship, and expert guidance from a brokerage that puts agents first.",
            "📅 Looking forward to welcoming you aboard!\nTake the next step toward a thriving career and unlock your full potential with us.",
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 10,
        },
        {
          id: "hour_text",
          type: "text",
          body: "Hi {{first_name|there}}, this is Marcel Bellucci with SPiRALNY. Just a friendly reminder that your appointment is in 1 hour at {{appointment_time}}! See you in the meeting: {{appointment_place|the link is in your email}}.",
          maxLateMinutes: 10,
          quietHours: "skip",
        },
        { id: "five_before", type: "before_appointment", minutes: 5 },
        {
          id: "start_email",
          type: "email",
          subject: "🚀 Your Appointment is Starting Now!",
          body: [
            "Hi {{first_name|there}},",
            "Just a quick reminder that your appointment with our broker, Marcel Bellucci, is in 5 minutes at {{appointment_time}}.",
            "Please join here: {{appointment_place|the link is in your confirmation email}}",
            APPT_FOOTNOTE,
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 5,
        },
        {
          id: "start_text",
          type: "text",
          body: "Hi {{first_name|there}}, this is Marcel Bellucci with SPiRALNY. Just a friendly reminder that your appointment is starting in 5 minutes! See you in the meeting: {{appointment_place|the link is in your email}}.",
          maxLateMinutes: 5,
          quietHours: "skip",
        },
        { id: "day_after", type: "before_appointment", minutes: -1440 },
        { id: "campaign_tag", type: "add_tag", tag: "2025 campaign" },
      ],
    },
  },
  {
    key: "contact_form_reply",
    name: "Reply to the website contact form",
    description:
      "When someone sends the contact form on spiralny.com, they get “Thank you for contacting SPiRALNY” and the team gets a text. Replaces HighLevel's “Contact Form Workflow”; it starts from Spiral OS's own contact form (Settings, Forms) once that's on spiralny.com.",
    definition: {
      trigger: { event: "form.submitted", match: { formKind: "contact" } },
      exits: ["removed", "opted_out"],
      steps: [
        { id: "alert", type: "alert", text: "Spiral OS: {{full_name|Someone}} sent the contact form on spiralny.com. Reply to them from their page in Leads." },
        {
          id: "thanks",
          type: "email",
          subject: "Thank you for contacting SPiRALNY",
          body: [
            "Thank You For Contacting Us!",
            "👋 Hi, {{first_name|there}}!",
            "We have received your request and will contact you as soon as possible to assist you.",
            "How can we help you?\nAre you interested in buying/selling, or renting?\nAre you interested in our 100% commission program?",
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 1440,
        },
      ],
    },
  },
  {
    key: "new_lead_first_contact",
    name: "New lead: alert, then a nudge if nobody has called",
    description:
      "New in Spiral OS (from the Plan of Action). When a new lead comes in from the website, the team gets a text at once. If nobody on the team has called, texted or emailed them 30 minutes later, the lead gets a short text and email from SPiRALNY. Stops the moment someone reaches them, they reply, or they sign up.",
    definition: {
      trigger: { event: "lead.created", match: { via: "website" }, when: { stageIs: ["new"] } },
      exits: ["contacted", "replied", "signed", "removed", "opted_out", "booked"],
      oncePerPerson: true,
      steps: [
        { id: "alert", type: "alert", text: "Spiral OS: new lead {{full_name|from the website}}. Call them while it's fresh." },
        { id: "wait", type: "wait", minutes: 30 },
        {
          id: "nudge_text",
          type: "text",
          body: "Hi {{first_name|there}}, this is SPiRALNY. I see you started your application with us. Do you have a few minutes for a quick call today? Reply here and we'll find a time. Reply STOP to opt out.",
          maxLateMinutes: 1440,
          quietHours: "defer",
        },
        {
          id: "nudge_email",
          type: "email",
          subject: "Your SPiRALNY application",
          body: [
            "Hi {{first_name|there}},",
            "I see you started your application with SPiRALNY. Thank you!",
            "Do you have a few minutes for a quick call? Just reply to this email with a good time, and we'll call you then.",
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 1440,
        },
      ],
    },
  },
  {
    key: "thinking_follow_up",
    name: "Follow-ups while they think it over",
    description:
      "New in Spiral OS (from the Plan of Action). When a lead moves to “Thinking it over”, they hear from SPiRALNY 2, 5, 10 and 21 days later. Stops if they reply, book a meeting, sign up or move to another stage.",
    definition: {
      trigger: { event: "stage.changed", match: { to: "thinking" } },
      exits: ["replied", "booked", "signed", "stage_left", "removed", "opted_out"],
      steps: [
        { id: "day2", type: "wait", days: 2, at: "10:00" },
        {
          id: "day2_text",
          type: "text",
          body: "Hi {{first_name|there}}, it's SPiRALNY. Any questions come up since we spoke? Happy to walk you through the numbers on our 100% plan. Reply STOP to opt out.",
          maxLateMinutes: 1440,
          quietHours: "defer",
        },
        { id: "day5", type: "wait", days: 3, at: "10:00" },
        {
          id: "day5_email",
          type: "email",
          subject: "Keep more of what you earn",
          body: [
            "Hi {{first_name|there}},",
            "Just following up on our conversation. At SPiRALNY you keep 100% of your commission, with the marketing tools and support to grow your business.",
            "[See how it works](https://spiralny.com/100-commission-brokerage/)",
            "If you have any questions, just reply to this email.",
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 1440,
        },
        { id: "day10", type: "wait", days: 5, at: "10:00" },
        {
          id: "day10_text",
          type: "text",
          body: "Hi {{first_name|there}}, SPiRALNY here. Would a quick call this week help you decide? Just reply with a good time.",
          maxLateMinutes: 1440,
          quietHours: "defer",
        },
        { id: "day21", type: "wait", days: 11, at: "10:00" },
        {
          id: "day21_email",
          type: "email",
          subject: "Still here when you're ready",
          body: NOT_INTERESTED[1].body,
          maxLateMinutes: 1440,
        },
      ],
    },
  },
  {
    key: "license_follow_up",
    name: "Check-ins while they get their license",
    description:
      "New in Spiral OS (from the Plan of Action). When a lead moves to “Getting their license”, SPiRALNY checks in every three weeks for three months. Stops if they reply, sign up or move to another stage.",
    definition: {
      trigger: { event: "stage.changed", match: { to: "getting_license" } },
      exits: ["replied", "signed", "stage_left", "removed", "opted_out"],
      steps: [
        { id: "week3", type: "wait", days: 21, at: "10:00" },
        {
          id: "week3_email",
          type: "email",
          subject: "How's your license coming along?",
          body: [
            "Hi {{first_name|there}},",
            "How is your licensing going? When you apply through the New York State eAccess system, use our Broker License Number: 10491208776, and we'll associate you right away.",
            "If you have any questions about the course, the exam or the application, just reply to this email.",
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 2880,
        },
        { id: "week6", type: "wait", days: 21, at: "10:00" },
        {
          id: "week6_text",
          type: "text",
          body: "Hi {{first_name|there}}, SPiRALNY here. How's the license going? Our Broker License Number for eAccess is 10491208776. Reply STOP to opt out.",
          maxLateMinutes: 2880,
          quietHours: "defer",
        },
        { id: "week9", type: "wait", days: 21, at: "10:00" },
        {
          id: "week9_email",
          type: "email",
          subject: "Ready when your license is",
          body: [
            "Hi {{first_name|there}},",
            "Just checking in. As soon as your license comes through, we'll get you set up with your SPiRALNY Workspace and the SPiRALNY Cloud.",
            "Our Broker License Number for eAccess: 10491208776",
            SIGN_OFF,
          ].join("\n\n"),
          maxLateMinutes: 2880,
        },
        { id: "week12", type: "wait", days: 21, at: "10:00" },
        {
          id: "week12_text",
          type: "text",
          body: "Hi {{first_name|there}}, it's SPiRALNY. Did your license come through? Reply here and we'll get you associated with us right away.",
          maxLateMinutes: 2880,
          quietHours: "defer",
        },
      ],
    },
  },
  {
    key: "not_interested_nurture",
    name: "Keep in touch with leads who said not now",
    description:
      "New in Spiral OS (from the Plan of Action), using the emails HighLevel's nurture sent in 2026. When the team moves a lead to “Not interested”, they get a light email about every seven weeks, five in all (about eight months). Stops if they reply, sign up, move to another stage or unsubscribe. People brought over from HighLevel never start this.",
    definition: {
      trigger: { event: "stage.changed", match: { to: "not_interested" } },
      exits: ["replied", "signed", "stage_left", "removed", "opted_out"],
      steps: NOT_INTERESTED.flatMap((e, i) => [
        { id: `wait${i + 1}`, type: "wait" as const, days: 49, at: "10:00" },
        { id: `email${i + 1}`, type: "email" as const, subject: e.subject, body: e.body, maxLateMinutes: 4320, purpose: "marketing" as const },
      ]),
    },
  },
];

/** Where each sits in Settings → Automations (a person can move them; the library never moves one back). */
const FOLDERS: Record<string, string> = {
  signup_welcome: "Sign-ups",
  agent_documents: "Sign-ups",
  unfinished_signup: "Sign-ups",
  licensing_association_welcome: "Sign-ups",
  benefits_100: "Offers",
  ce_coupon: "Offers",
  appointment_reminders: "Meetings",
  contact_form_reply: "New leads",
  new_lead_first_contact: "New leads",
  thinking_follow_up: "Follow-ups",
  license_follow_up: "Follow-ups",
  not_interested_nurture: "Follow-ups",
};

export const LIBRARY: AutomationSpec[] = SPECS.map((s) => ({ ...s, folder: FOLDERS[s.key] }));
