"use client";

import { useTheme } from "next-themes";
import { Monitor, Moon, Sun } from "lucide-react";
import { AiBadge } from "@/components/common/ai";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { AiFeature, ReplyTone, Settings, ThemePreference } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";
import { SettingRow, SettingsSection, panel } from "./settings-section";

const AI_COPY: Record<AiFeature, { title: string; description: string }> = {
  autoCategorize: { title: "Sort new mail", description: "Give every email an action status and a type." },
  priorityScoring: { title: "Priority", description: "Rank mail by who sent it, deadlines and how you usually respond." },
  summaries: { title: "Summaries and action items", description: "A short summary at the top of long threads." },
  smartReplies: { title: "Smart replies", description: "Suggested replies and full drafts in your tone." },
  followUpDetection: { title: "Follow-up nudges", description: "Notice when someone hasn't replied and draft a nudge." },
  meetingExtraction: { title: "Meetings and events", description: "Pull invites, reschedules and deadlines into your calendar." },
  unsubscribeSuggestions: { title: "Unsubscribe suggestions", description: "Point out newsletters you never open." },
  dailyBriefing: { title: "Daily briefing", description: "A short note on the dashboard about what needs you today." },
};

const TONES: { value: ReplyTone; label: string; example: string }[] = [
  { value: "concise", label: "Concise", example: "Thanks, Thursday works. See you then." },
  { value: "friendly", label: "Friendly", example: "Thanks so much! Thursday works great, see you then." },
  { value: "formal", label: "Formal", example: "Thank you. Thursday suits me well; I look forward to it." },
];

const THEMES: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "Match system", icon: Monitor },
];

const FOLLOW_UP_DAYS = [1, 2, 3, 5, 7, 14];

function useSettings() {
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  return [settings, (patch: Partial<Settings>) => void updateSettings(patch)] as const;
}

export function FollowUpSettings() {
  const [settings, update] = useSettings();
  return (
    <SettingsSection id="follow-ups" title="Follow-ups">
      <div className={panel}>
        <SettingRow
          title="Remind me after"
          description="Used when you send with “Remind me if no reply” or press “Remind me” on a thread."
          htmlFor="follow-up-days"
        >
          <Select
            value={String(settings.defaultFollowUpDays)}
            onValueChange={(v) => update({ defaultFollowUpDays: Number(v) })}
          >
            <SelectTrigger id="follow-up-days" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FOLLOW_UP_DAYS.map((d) => (
                <SelectItem key={d} value={String(d)}>
                  {d === 7 ? "1 week" : d === 14 ? "2 weeks" : `${d} ${d === 1 ? "day" : "days"}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
      </div>
    </SettingsSection>
  );
}

export function AiSettings() {
  const [settings, update] = useSettings();
  const setFeature = (feature: AiFeature, on: boolean) => update({ ai: { ...settings.ai, [feature]: on } });

  return (
    <SettingsSection
      id="ai"
      title="AI features"
      description={
        <>
          Everything the AI adds is marked with <AiBadge label={null} className="inline-flex align-middle" />. Turn
          off anything you&apos;d rather do yourself.
        </>
      }
    >
      <div className="space-y-6">
        <div className={panel}>
          {(Object.keys(AI_COPY) as AiFeature[]).map((f) => (
            <SettingRow key={f} title={AI_COPY[f].title} description={AI_COPY[f].description} htmlFor={`ai-${f}`}>
              <Switch id={`ai-${f}`} checked={settings.ai[f]} onCheckedChange={(on) => setFeature(f, on)} />
            </SettingRow>
          ))}
        </div>

        <fieldset>
          <legend className="mb-2 text-sm font-medium">Reply tone</legend>
          <RadioGroup
            value={settings.ai.replyTone}
            onValueChange={(v) => update({ ai: { ...settings.ai, replyTone: v as ReplyTone } })}
            className="grid gap-2 sm:grid-cols-3"
          >
            {TONES.map((t) => (
              <label
                key={t.value}
                className={cn(
                  "flex cursor-pointer flex-col gap-2 rounded-xl border p-3.5 transition-colors hover:bg-muted/40",
                  settings.ai.replyTone === t.value && "border-foreground/40 bg-muted/40",
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <RadioGroupItem value={t.value} />
                  {t.label}
                </span>
                <span className="font-serif text-sm text-muted-foreground">“{t.example}”</span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>
      </div>
    </SettingsSection>
  );
}

const NOTIFICATION_COPY: Record<keyof Settings["notifications"], { title: string; description: string }> = {
  needsReply: { title: "Someone needs a reply", description: "Only for high-priority mail." },
  followUpDue: { title: "A follow-up is due", description: "When a reply you're waiting on is late." },
  meetingChanges: { title: "Meeting changes", description: "Reschedules and cancellations." },
  dailyDigest: { title: "Morning digest", description: "Your daily briefing by email at 8 AM." },
};

export function NotificationSettings() {
  const [settings, update] = useSettings();
  return (
    <SettingsSection id="notifications" title="Notifications" description="Clearbox stays quiet unless something needs you.">
      <div className={panel}>
        {(Object.keys(NOTIFICATION_COPY) as (keyof Settings["notifications"])[]).map((k) => (
          <SettingRow key={k} title={NOTIFICATION_COPY[k].title} description={NOTIFICATION_COPY[k].description} htmlFor={`notify-${k}`}>
            <Switch
              id={`notify-${k}`}
              checked={settings.notifications[k]}
              onCheckedChange={(on) => update({ notifications: { ...settings.notifications, [k]: on } })}
            />
          </SettingRow>
        ))}
      </div>
    </SettingsSection>
  );
}

export function AppearanceSettings() {
  const { theme, setTheme } = useTheme();
  const [, update] = useSettings();
  return (
    <SettingsSection id="appearance" title="Appearance">
      <RadioGroup
        value={theme ?? "system"}
        onValueChange={(v) => {
          setTheme(v);
          update({ theme: v as ThemePreference });
        }}
        aria-label="Theme"
        className="grid grid-cols-3 gap-2"
      >
        {THEMES.map(({ value, label, icon: Icon }) => (
          <label
            key={value}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-xl border p-3.5 text-sm font-medium transition-colors hover:bg-muted/40 has-focus-visible:ring-2 has-focus-visible:ring-ring/50",
              theme === value && "border-foreground/40 bg-muted/40",
            )}
          >
            <RadioGroupItem value={value} className="sr-only" />
            <Icon aria-hidden className="size-4 text-muted-foreground" />
            {label}
          </label>
        ))}
      </RadioGroup>
    </SettingsSection>
  );
}
