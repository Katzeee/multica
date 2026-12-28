"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, History } from "@multica/ui/icons";
import { FRESH_SESSION_IDLE_PRESETS } from "@multica/core/agents";
import {
  PickerItem,
  PropertyPicker,
} from "../../../issues/components/pickers";
import { SettingsRow } from "../../../settings/components/settings-layout";
import { useT } from "../../../i18n";

type AgentsT = ReturnType<typeof useT<"agents">>["t"];

function formatPresetLabel(minutes: number | null, t: AgentsT): string {
  if (minutes === null) return t(($) => $.pickers.fresh_session_idle_off);
  if (minutes < 60) {
    return t(($) => $.pickers.fresh_session_idle_minutes, { count: minutes });
  }
  if (minutes <= 1440 && minutes % 60 === 0) {
    return t(($) => $.pickers.fresh_session_idle_hours, { count: minutes / 60 });
  }
  if (minutes % 1440 === 0) {
    return t(($) => $.pickers.fresh_session_idle_days, { count: minutes / 1440 });
  }
  return t(($) => $.pickers.fresh_session_idle_minutes, { count: minutes });
}

export function FreshSessionIdleField({
  label,
  value,
  canEdit,
  onChange,
}: {
  label: ReactNode;
  value: number | null;
  canEdit: boolean;
  onChange: (next: number | null) => Promise<void> | void;
}) {
  return (
    <SettingsRow label={label} size="select-wide">
      <FreshSessionIdlePicker
        value={value}
        canEdit={canEdit}
        onChange={onChange}
      />
    </SettingsRow>
  );
}

function FreshSessionIdlePicker({
  value,
  canEdit,
  onChange,
}: {
  value: number | null;
  canEdit: boolean;
  onChange: (next: number | null) => Promise<void> | void;
}) {
  const { t } = useT("agents");
  const [open, setOpen] = useState(false);

  const options: (number | null)[] = [null, ...FRESH_SESSION_IDLE_PRESETS];
  if (value !== null && !options.includes(value)) {
    options.push(value);
  }
  const triggerLabel = formatPresetLabel(value, t);
  const triggerTitle = t(($) => $.pickers.fresh_session_idle_tooltip, {
    value: triggerLabel,
  });

  const select = async (next: number | null) => {
    setOpen(false);
    if (next !== value) await onChange(next);
  };

  const display = (
    <div className="flex min-h-10 items-center gap-2 rounded-lg border border-input bg-input/50 px-3 text-body text-muted-foreground">
      <History className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{triggerLabel}</span>
    </div>
  );
  if (!canEdit) return display;

  return (
    <PropertyPicker
      open={open}
      onOpenChange={setOpen}
      width="w-[var(--anchor-width)] min-w-[14rem] max-w-md"
      align="start"
      tooltip={triggerTitle}
      triggerRender={
        <button
          type="button"
          className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent px-3 text-left text-body transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-label={triggerTitle}
        />
      }
      trigger={
        <>
          <History
            className="h-4 w-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">{triggerLabel}</span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${
              open ? "rotate-180" : ""
            }`}
            aria-hidden="true"
          />
        </>
      }
    >
      {options.map((minutes) => (
        <PickerItem
          key={minutes === null ? "off" : String(minutes)}
          selected={minutes === value}
          onClick={() => void select(minutes)}
        >
          <span className="truncate text-label font-medium">
            {formatPresetLabel(minutes, t)}
          </span>
        </PickerItem>
      ))}
    </PropertyPicker>
  );
}
