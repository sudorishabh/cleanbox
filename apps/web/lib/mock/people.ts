import type { Person } from "@/lib/types";

/** Fictional people and senders used across the mock inboxes. */
export const PEOPLE = {
  // The user, one identity per account
  meWork: { name: "Alex Morgan", email: "alex.morgan@northwindlabs.co" },
  meConsulting: { name: "Alex Morgan", email: "alex@morganadvisory.co" },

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

  // Consulting practice: clients and partners
  sofia: { name: "Sofia Marin", email: "sofia.marin@verdantfoods.com", isVip: true, relationship: "Client (COO, Verdant Foods)" },
  verdantLegal: { name: "Tom Becker", email: "tom.becker@verdantfoods.com", relationship: "Client legal counsel" },
  verdantAp: { name: "Verdant Foods Accounts Payable", email: "ap@verdantfoods.com" },
  ben: { name: "Ben Adeyemi", email: "ben@looplogistics.io", relationship: "Client (Founder, Loop Logistics)" },
  grace: { name: "Grace Liu", email: "grace@morganadvisory.co", isVip: true, relationship: "Your business partner" },
  diego: { name: "Diego Santos", email: "diego@santosstudio.design", relationship: "Freelance designer" },
  accountant: { name: "Martin Kowalski", email: "martin@kowalskireed.com", relationship: "Accountant" },
  helen: { name: "Helen Ortiz", email: "h.ortiz@lakeshore.edu", relationship: "Professor, Lakeshore University" },
  podcastHost: { name: "Mark Ellison", email: "mark@operatorhour.fm", relationship: "Podcast host" },
  peer: { name: "Ellie Brooks", email: "ellie@brooksstrategy.com", relationship: "Peer consultant" },

  // Consulting practice: vendors and services
  skyharbor: { name: "SkyHarbor Airlines", email: "itinerary@skyharbor.com" },
  insurer: { name: "Harborline Insurance", email: "business@harborline.com" },
  lumenBank: { name: "Lumen Bank Business", email: "statements@lumenbank.com" },
  awsBilling: { name: "Amazon Web Services", email: "aws-billing@amazon.com" },
  amazonBusiness: { name: "Amazon Business", email: "order-update@amazon.com" },
  ledgerly: { name: "Ledgerly", email: "notifications@ledgerly.app" },
  meetwave: { name: "Meetwave", email: "billing@meetwave.io" },
  foundry: { name: "Foundry Coworking", email: "members@foundrycowork.com" },
  foundryPromo: { name: "Foundry Coworking", email: "hello@foundrycowork.com" },
  slideCraft: { name: "SlideCraft Pro", email: "offers@slidecraft.app" },
  cloudDesk: { name: "CloudDesk", email: "team@clouddesk.io" },
  summit: { name: "SaaS Leaders Summit", email: "speakers@saasleaders.org" },
  productGuild: { name: "Product Guild", email: "events@productguild.org" },
  morningBrief: { name: "The Morning Brief", email: "brief@morningbrief.news" },
  consultingQuarterly: { name: "Consulting Quarterly", email: "editors@consultingquarterly.com" },
  fieldNotes: { name: "Field Notes by Ana Ruiz", email: "ana@fieldnotes.substack.com" },
  seoSpam: { name: "Rank Boost Agency", email: "growth@rankboost-guaranteed.biz" },
  domainSpam: { name: "Domain Services Center", email: "renewals@domain-registry-notice.net" },
  awardSpam: { name: "Global Business Awards", email: "nominations@top100-consultants-award.info" },
} satisfies Record<string, Person>;

export type PersonKey = keyof typeof PEOPLE;
