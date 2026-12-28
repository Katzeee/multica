import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithI18n } from "../../../test/i18n";
import { FreshSessionIdleField } from "./fresh-session-idle-field";

describe("FreshSessionIdleField", () => {
  it("renders Off when null and lets the user pick a preset", async () => {
    const onChange = vi.fn();
    renderWithI18n(
      <FreshSessionIdleField
        label="Auto-start new session"
        value={null}
        canEdit
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Auto-start new session: Off" });
    fireEvent.click(trigger);

    expect(await screen.findByText("5 minutes")).toBeInTheDocument();
    expect(screen.getByText("1 hour")).toBeInTheDocument();
    expect(screen.getByText("12 hours")).toBeInTheDocument();
    expect(screen.getByText("24 hours")).toBeInTheDocument();
    expect(screen.getByText("3 days")).toBeInTheDocument();
    expect(screen.getByText("7 days")).toBeInTheDocument();

    fireEvent.click(screen.getByText("3 days"));
    expect(onChange).toHaveBeenCalledWith(4320);
    await waitFor(() => expect(screen.queryByText("3 days")).not.toBeInTheDocument());
  });

  it("renders a read-only display when canEdit is false", () => {
    renderWithI18n(
      <FreshSessionIdleField
        label="Auto-start new session"
        value={60}
        canEdit={false}
        onChange={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("1 hour")).toBeInTheDocument();
  });
});
