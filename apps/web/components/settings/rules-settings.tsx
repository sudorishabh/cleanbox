"use client";

import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { PRIORITY_META } from "@/lib/categories";
import { ACTION_STATUSES, EMAIL_TYPES, PRIORITY_LEVELS, type Category, type Rule } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";
import { SettingsSection, panel } from "./settings-section";

type ActionKind = keyof Rule["then"];

const FIELD_LABEL: Record<Rule["when"]["field"], string> = {
  from: "sender",
  domain: "sender's domain",
  subject: "subject",
};
const ACTION_LABEL: Record<ActionKind, string> = {
  setType: "file it as",
  setStatus: "move it to",
  addLabelId: "add the label",
  setPriority: "set priority to",
};
const PLACEHOLDER: Record<Rule["when"]["field"], string> = {
  from: "name@example.com",
  domain: "example.com",
  subject: "invoice",
};

function actionOf(rule: Rule): [ActionKind, string] {
  const entry = Object.entries(rule.then).find(([, v]) => v !== undefined);
  return entry ? [entry[0] as ActionKind, String(entry[1])] : ["setType", "newsletter"];
}

/** Options for the action's target, named the way the user named them. */
function targets(kind: ActionKind, categories: Category[]): { value: string; label: string }[] {
  const name = (k: Category["kind"], key: string) => categories.find((c) => c.kind === k && c.key === key)?.name ?? key;
  switch (kind) {
    case "setType":
      return EMAIL_TYPES.map((t) => ({ value: t, label: name("type", t) }));
    case "setStatus":
      return ACTION_STATUSES.map((s) => ({ value: s, label: name("status", s) }));
    case "addLabelId":
      return categories.filter((c) => c.kind === "label").map((c) => ({ value: c.key, label: c.name }));
    case "setPriority":
      return PRIORITY_LEVELS.map((p) => ({ value: p, label: PRIORITY_META[p].label.replace(" priority", "") }));
  }
}

const small = "w-auto";

function RuleRow({
  rule,
  categories,
  onChange,
  onDelete,
}: {
  rule: Rule;
  categories: Category[];
  onChange(rule: Rule): void;
  onDelete(): void;
}) {
  const [kind, value] = actionOf(rule);
  const options = targets(kind, categories);
  const setWhen = (patch: Partial<Rule["when"]>) => onChange({ ...rule, when: { ...rule.when, ...patch } });

  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <Switch
        checked={rule.enabled}
        onCheckedChange={(enabled) => onChange({ ...rule, enabled })}
        aria-label={rule.enabled ? "Turn rule off" : "Turn rule on"}
        className="mt-1.5"
      />
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-2 text-sm transition-opacity",
          !rule.enabled && "opacity-55",
        )}
      >
        <span>When the</span>
        <Select value={rule.when.field} onValueChange={(field) => setWhen({ field: field as Rule["when"]["field"] })}>
          <SelectTrigger size="sm" className={small} aria-label="Field">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(FIELD_LABEL).map(([v, l]) => (
              <SelectItem key={v} value={v}>
                {l}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={rule.when.op} onValueChange={(op) => setWhen({ op: op as Rule["when"]["op"] })}>
          <SelectTrigger size="sm" className={small} aria-label="Match">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="contains">contains</SelectItem>
            <SelectItem value="equals">is</SelectItem>
          </SelectContent>
        </Select>
        <Input
          aria-label="Value to match"
          defaultValue={rule.when.value}
          placeholder={PLACEHOLDER[rule.when.field]}
          onBlur={(e) => e.target.value.trim() !== rule.when.value && setWhen({ value: e.target.value.trim() })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="h-7 w-48"
        />
        <span>then</span>
        <Select
          value={kind}
          onValueChange={(k) => {
            const first = targets(k as ActionKind, categories)[0]?.value;
            onChange({ ...rule, then: first ? { [k]: first } : {} });
          }}
        >
          <SelectTrigger size="sm" className={small} aria-label="Action">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(ACTION_LABEL).map(([v, l]) => (
              <SelectItem key={v} value={v}>
                {l}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={value} onValueChange={(v) => onChange({ ...rule, then: { [kind]: v } })}>
          <SelectTrigger size="sm" className={small} aria-label="Target">
            <SelectValue placeholder="Choose…" />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label="Delete rule" onClick={onDelete}>
        <Trash2 />
      </Button>
    </li>
  );
}

export function RulesSettings() {
  const rules = useSettingsStore((s) => s.rules);
  const categories = useSettingsStore((s) => s.categories);
  const setRules = useSettingsStore((s) => s.setRules);

  const add = () =>
    void setRules([
      ...rules,
      {
        id: `rule-${crypto.randomUUID().slice(0, 8)}`,
        enabled: true,
        when: { field: "domain", op: "equals", value: "" },
        then: { setType: "newsletter" },
      },
    ]);

  const remove = (rule: Rule) => {
    const before = rules;
    void setRules(rules.filter((r) => r.id !== rule.id));
    toast.success("Rule deleted", { action: { label: "Undo", onClick: () => void setRules(before) } });
  };

  return (
    <SettingsSection
      id="rules"
      title="Rules"
      description="Rules run before the AI, so they always win. They apply to new mail as it arrives."
      action={
        <Button size="sm" variant="outline" onClick={add}>
          <Plus /> Add rule
        </Button>
      }
    >
      {rules.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          No rules yet. Add one to always file a sender or subject the same way.
        </p>
      ) : (
        <ul className={panel}>
          {rules.map((r) => (
            <RuleRow
              key={r.id}
              rule={r}
              categories={categories}
              onChange={(next) => void setRules(rules.map((x) => (x.id === r.id ? next : x)))}
              onDelete={() => remove(r)}
            />
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
