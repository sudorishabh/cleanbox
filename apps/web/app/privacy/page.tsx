import type { Metadata } from "next";
import Link from "next/link";
import { Wordmark } from "@/components/shell/logo";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { APP_NAME } from "@/lib/config";

export const metadata: Metadata = { title: "Privacy policy" };

/**
 * The privacy policy, public and linked from sign-in, onboarding and Settings. Draft from
 * PHASE2_DESIGN.md §11: a lawyer reviews it, and the [bracketed] items are filled in, before
 * launch. The short version is components/common/email-use.tsx; change both together.
 */
export default function PrivacyPage() {
  return (
    <div className="flex min-h-svh flex-col">
      <header className="flex items-center justify-between gap-4 px-5 py-4 sm:px-8">
        <Link href="/" aria-label={`${APP_NAME} home`}>
          <Wordmark />
        </Link>
        <ThemeToggle />
      </header>
      <main className="px-5 pt-6 pb-20 sm:px-8">
        <article className="mx-auto max-w-[68ch] text-[15px] leading-relaxed">
          <h1 className="font-serif text-4xl leading-[1.1] tracking-tight text-balance">{APP_NAME} privacy policy</h1>
          <p className="mt-3 text-sm text-muted-foreground">Last updated [date]</p>

          <Section title={`What ${APP_NAME} is`}>
            <p>
              {APP_NAME} sorts your email by what needs your attention and uses AI to summarize threads and draft replies.
              This policy explains what we access, what we keep, who processes it, and how to take it with you or delete
              it.
            </p>
          </Section>

          <Section title="Signing in">
            <p>
              You sign in with Google or Microsoft. We receive your name, email address and an account identifier. We
              don&apos;t receive or store your password. Signing in doesn&apos;t give us access to your email; you connect
              mailboxes separately.
            </p>
          </Section>

          <Section title="What we access when you connect a mailbox">
            <ul>
              <li>
                Gmail: we read and modify messages and labels, create drafts and send mail (<code>gmail.modify</code>),
                and create and respond to events on calendars you own (<code>calendar.events.owned</code>).
              </li>
              <li>Outlook: we read and write mail and calendar events and send mail on your behalf.</li>
            </ul>
            <p>We use this access only to provide {APP_NAME}&apos;s features to you.</p>
          </Section>

          <Section title="What we store">
            <ul>
              <li>Message details: sender, recipients, dates, labels, and attachment names and sizes.</li>
              <li>
                Each message&apos;s subject line and a short preview (up to about 200 characters), so your inbox loads
                quickly. We encrypt these individually.
              </li>
              <li>
                The results of sorting and AI processing: categories, priority, action items, meeting details, and your
                corrections to categories. Action items, meeting titles, places and links, and the reasons for each
                category are encrypted, because they can quote your mail.
              </li>
              <li>Your settings, rules and labels.</li>
              <li>Sign-in tokens for your mailboxes, encrypted.</li>
            </ul>
          </Section>

          <Section title="What we don't store">
            <ul>
              <li>
                Full message bodies. They are fetched from your provider when you open a thread and held in an encrypted
                cache for at most 15 minutes.
              </li>
              <li>Attachments. They are never downloaded or stored.</li>
              <li>
                Emails you schedule with &ldquo;Send later&rdquo;. They stay in your own Drafts folder until they are sent;
                we store only the draft&apos;s identifier and send time.
              </li>
            </ul>
          </Section>

          <Section title="How AI uses your email">
            <p>
              To sort, summarize and draft, we send the relevant parts of a message to OpenAI: sender, subject, date and
              the message text, with quoted replies and signatures removed. We send this only when needed for a feature
              you use or have turned on.
            </p>
            <ul>
              <li>We instruct OpenAI not to store requests for later use.</li>
              <li>We have turned off any sharing of data with OpenAI for model training.</li>
              <li>
                OpenAI keeps requests for up to 30 days only to detect abuse, then deletes them. [Update this line when
                zero data retention is approved.]
              </li>
              <li>
                When you correct a category, {APP_NAME} uses that correction to improve sorting for your account only.
                Your data is never used to train or improve AI models for anyone else.
              </li>
            </ul>
          </Section>

          <Section title="Google user data">
            <p>
              {APP_NAME}&apos;s use and transfer to any other app of information received from Google APIs will adhere to
              the{" "}
              <a
                href="https://developers.google.com/terms/api-services-user-data-policy"
                className="underline underline-offset-4"
                rel="noreferrer"
              >
                Google API Services User Data Policy
              </a>
              , including the Limited Use requirements. We don&apos;t sell your data, use it for advertising, or let people
              read it, except with your consent, for security, or as required by law.
            </p>
          </Section>

          <Section title="Subprocessors">
            <ul>
              <li>OpenAI: AI processing, as described above.</li>
              <li>[Hosting provider]: application hosting, database and cache.</li>
            </ul>
            <p>Google and Microsoft provide your mailbox data at your request; they are not our subprocessors.</p>
          </Section>

          <Section title="Taking your data with you">
            <p>
              In Settings, under Your data, you can download everything we store about you as one file. We prepare it when
              you ask, keep it encrypted for at most an hour, and delete it as soon as you download it. It never contains
              your mailbox sign-in tokens.
            </p>
          </Section>

          <Section title="Deleting your data">
            <ul>
              <li>
                Disconnecting a mailbox revokes our access and deletes everything we hold from it, including subjects,
                previews and corrections.
              </li>
              <li>
                Deleting your account, in Settings under Your data, revokes access to every mailbox and deletes all your
                data straight away, including anything cached.
              </li>
              <li>
                We keep a minimal security log of account events (sign-up, linking another sign-in, connecting and disconnecting a mailbox, export,
                deletion). It contains no email content and can&apos;t identify you.
              </li>
              <li>You can also revoke access from your Google or Microsoft account settings at any time.</li>
            </ul>
          </Section>

          <Section title="Security">
            <p>
              All traffic uses HTTPS. Tokens, subjects, previews and the AI results that quote your mail are encrypted at
              rest with keys held in a secret manager. We never log email content. To keep the service running we record
              counts and timings of requests and background jobs, which contain no email content.
            </p>
          </Section>

          <Section title="Contact">
            <p>[privacy contact email]</p>
            <p>[company name and address]</p>
          </Section>
        </article>
      </main>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10 space-y-3 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[13px] [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}
