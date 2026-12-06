import { afterEach, describe, expect, it } from "vitest";
import { currentToasts, dismissToast, toast } from "./toast";

const titles = () => currentToasts().map((item) => item.title);

describe("toast queue", () => {
  afterEach(() => {
    for (const item of currentToasts()) dismissToast(item.id);
  });

  it("shows at most three toasts, dropping the oldest success first", () => {
    for (const title of ["one", "two", "three", "four"]) toast({ title });
    expect(titles()).toEqual(["two", "three", "four"]);
  });

  // Review fix: an unread error must not be pushed out by later successes.
  it("never drops an error toast to make room", () => {
    toast({ title: "Payment not recorded", variant: "error" });
    for (const title of ["a", "b", "c"]) toast({ title });
    expect(titles()).toEqual(["Payment not recorded", "b", "c"]);
  });

  it("keeps every error even beyond the limit", () => {
    for (const title of ["e1", "e2", "e3", "e4"]) toast({ title, variant: "error" });
    expect(titles()).toEqual(["e1", "e2", "e3", "e4"]);
  });

  it("dismissToast removes only that toast", () => {
    const first = toast({ title: "first" });
    toast({ title: "second" });
    dismissToast(first);
    expect(titles()).toEqual(["second"]);
  });
});
