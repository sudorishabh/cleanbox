import type { Person } from "@/lib/types";

/** Fictional people and senders used across the mock inboxes. */
export const PEOPLE = {
  // The user, one identity per account
  meWork: { name: "Alex Morgan", email: "alex.morgan@northwindlabs.co" },
  mePersonal: { name: "Alex Morgan", email: "alexmorgan.mail@gmail.com" },

  // Work: Northwind Labs
  priya: { name: "Priya Shah", email: "priya.shah@northwindlabs.co", isVip: true, relationship: "Your manager" },
  rachel: { name: "Rachel Kim", email: "rachel.kim@northwindlabs.co", isVip: true, relationship: "CEO" },
  dan: { name: "Daniel Okafor", email: "daniel.okafor@northwindlabs.co", relationship: "Engineering lead" },
  mei: { name: "Mei Tanaka", email: "mei.tanaka@northwindlabs.co", relationship: "Designer on your team" },
  sam: { name: "Sam Rivera", email: "sam.rivera@northwindlabs.co", relationship: "Data analyst" },
  jordan: { name: "Jordan Blake", email: "jordan.blake@northwindlabs.co", relationship: "Sales director" },
  omar: { name: "Omar Haddad", email: "omar.haddad@northwindlabs.co", relationship: "Legal counsel" },
  nina: { name: "Nina Patel", email: "nina.patel@northwindlabs.co", relationship: "Recruiter" },
  peopleTeam: { name: "People Team", email: "people@northwindlabs.co" },
  itHelp: { name: "IT Helpdesk", email: "helpdesk@northwindlabs.co" },
  ap: { name: "Accounts Payable", email: "ap@northwindlabs.co" },

  // Work: external
  lena: { name: "Lena Fischer", email: "lena.fischer@halcyonhealth.com", isVip: true, relationship: "Key client" },
  marcus: { name: "Marcus Webb", email: "marcus.webb@brightline-retail.com", relationship: "Client" },
  theo: { name: "Theo Laurent", email: "theo.laurent@fastmail.com", relationship: "Candidate" },
  canvasly: { name: "Canvasly Billing", email: "billing@canvasly.app" },
  canvaslyRep: { name: "Hannah Price", email: "hannah.price@canvasly.app", relationship: "Vendor account manager" },
  productCon: { name: "ProductCon", email: "hello@productcon.io" },
  metricly: { name: "Metricly Webinars", email: "events@metricly.com" },
  productBrief: { name: "The Product Brief", email: "issue@productbrief.news" },
  stackedWeekly: { name: "Stacked Weekly", email: "editor@stackedweekly.dev" },
  designDigest: { name: "Design Digest", email: "digest@designdigest.co" },
  phishWork: { name: "Microsoft 365 Security", email: "no-reply@m365-verify-account.co" },
  travelDesk: { name: "Northwind Travel Desk", email: "travel@northwindlabs.co" },

  // Personal
  mom: { name: "Linda Morgan", email: "linda.morgan@outlook.com", isVip: true, relationship: "Family" },
  jamie: { name: "Jamie Chen", email: "jamie.chen@gmail.com", isVip: true, relationship: "Partner" },
  ravi: { name: "Ravi Kumar", email: "ravi.kumar@gmail.com", relationship: "Friend" },
  ellie: { name: "Ellie Brooks", email: "ellie.brooks@gmail.com", relationship: "Friend" },
  greg: { name: "Greg Patterson", email: "greg@pattersonproperties.com", relationship: "Landlord" },
  dentist: { name: "Bright Smile Dental", email: "appointments@brightsmiledental.com" },
  amazon: { name: "Amazon", email: "order-update@amazon.com" },
  skyharbor: { name: "SkyHarbor Airlines", email: "itinerary@skyharbor.com" },
  lumenBank: { name: "Lumen Bank", email: "statements@lumenbank.com" },
  cityUtilities: { name: "City Power & Water", email: "billing@citypowerwater.gov" },
  peakFitness: { name: "Peak Fitness", email: "members@peakfitness.club" },
  trailhead: { name: "Trailhead Outfitters", email: "orders@trailheadoutfitters.com" },
  trailheadPromo: { name: "Trailhead Outfitters", email: "deals@trailheadoutfitters.com" },
  brewCo: { name: "Brew & Bean", email: "hello@brewandbean.coffee" },
  streamBox: { name: "StreamBox", email: "offers@streambox.tv" },
  dailySip: { name: "The Daily Sip", email: "morning@thedailysip.com" },
  saltFern: { name: "Salt & Fern Kitchen", email: "recipes@saltandfern.com" },
  fieldNotes: { name: "Field Notes by Ana Ruiz", email: "ana@fieldnotes.substack.com" },
  eventique: { name: "Eventique Tickets", email: "tickets@eventique.com" },
  marathon: { name: "Riverside City Marathon", email: "runners@riversidemarathon.org" },
  fixIt: { name: "Carlos Mendez", email: "carlos@mendezrenovations.com", relationship: "Contractor" },
  insurer: { name: "Harborline Insurance", email: "claims@harborline.com" },
  dmv: { name: "State Motor Vehicles", email: "renewals@dmv-services.gov" },
  cryptoSpam: { name: "Crypto Gains Club", email: "vip@crypto-gains-club.biz" },
  parcelSpam: { name: "Parcel Delivery Notice", email: "notice@parcel-redelivery-help.net" },
  prizeSpam: { name: "Rewards Center", email: "winner@claim-your-reward-now.info" },
} satisfies Record<string, Person>;

export type PersonKey = keyof typeof PEOPLE;
