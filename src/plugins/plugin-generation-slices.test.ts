import { expect, it, vi } from "vitest";
import { finishGenerationSlices } from "./plugin-generation-slices.js";

it("coalesces cheap batches but gives the event loop a turn after slow work and checks custody each step", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  let turns = 0;
  function* steps() {
    for (let index = 0; index < 8; index++) {
      expect(turns).toBe(0);
      yield;
    }
    expect(turns).toBe(1);
    clock.mockReturnValue(3);
    yield;
    expect(turns).toBe(2);
    return "done";
  }
  const generator = steps();
  const check = vi.fn();
  try {
    expect(
      await finishGenerationSlices(
        () => generator.next(),
        check,
        async () => {
          turns++;
        },
      ),
    ).toBe("done");
    expect(check).toHaveBeenCalledTimes(9);
  } finally {
    clock.mockRestore();
  }
});
