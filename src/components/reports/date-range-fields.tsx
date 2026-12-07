"use client";

import { useState } from "react";
import { Label } from "@/components/ui/label";
import { SELECT_CLASS } from "./property-select";

/**
 * A "From" and "To" date pair for a GET filter form: each one's picker is limited by the other
 * (so "From" can't pass "To" in the browser), and the form is refused by the browser's own
 * validation if the range is typed backwards. The server checks again (a bad range is dropped
 * with a message).
 */
export function DateRangeFields({
  from: initialFrom,
  to: initialTo,
}: {
  from: string;
  to: string;
}) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  return (
    <>
      <div className="flex flex-col gap-2">
        <Label htmlFor="from">From</Label>
        <input
          id="from"
          name="from"
          type="date"
          value={from}
          max={to || undefined}
          onChange={(event) => setFrom(event.target.value)}
          className={SELECT_CLASS}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="to">To</Label>
        <input
          id="to"
          name="to"
          type="date"
          value={to}
          min={from || undefined}
          onChange={(event) => setTo(event.target.value)}
          className={SELECT_CLASS}
        />
      </div>
    </>
  );
}
