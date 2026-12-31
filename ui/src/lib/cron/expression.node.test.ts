import { expect, it } from "vitest";
import "../../i18n/locales/en-cron.ts";
import { i18n, t } from "../../i18n/lib/translate.ts";
import { createStateWithRequest, createMethodRequest } from "./cron.test-support.ts";
import { validateCronForm } from "./form.ts";
import { addCronJob } from "./index.ts";
import { DEFAULT_CRON_FORM } from "./state.ts";

function errors(cronExpr: string, cronTz = "") {
  return validateCronForm({ ...DEFAULT_CRON_FORM, scheduleKind: "cron", cronExpr, cronTz });
}

it("distinguishes time ranges from field count and timezone errors", async () => {
  const previous = i18n.getLocale();
  try {
    for (const locale of ["zh-CN", "en"] as const) {
      await i18n.setLocale(locale);
      for (const prefix of ["", "0 "]) {
        expect(t(errors(prefix + "70 9 * * *").cronExpr ?? "")).toMatch(
          locale === "en" ? /minute.*0.*59/i : /分钟.*0.*59/,
        );
        expect(t(errors(prefix + "15 25 * * *").cronExpr ?? "")).toMatch(
          locale === "en" ? /hour.*0.*23/i : /小时.*0.*23/,
        );
      }
    }
  } finally {
    await i18n.setLocale(previous);
  }
  expect(errors("15 9 * *").cronExpr).toBe("cron.errors.cronExprInvalid");
  expect(errors("15 9 * * 1").cronExpr).toBeUndefined();
  expect(errors("15 9 * * 1", "Invalid/Zone").cronTz).toBe("cron.errors.cronTzInvalid");
});

it.each(["70 9 * * *", "15 25 * * *"])(
  "blocks saving %s before calling the Gateway",
  async (cronExpr) => {
    const request = createMethodRequest({});
    const state = createStateWithRequest(request, {
      cronForm: {
        ...DEFAULT_CRON_FORM,
        name: "Example",
        payloadText: "Example",
        scheduleKind: "cron",
        cronExpr,
      },
    });
    expect(validateCronForm({ ...state.cronForm, cronExpr: "15 9 * * 1" })).toEqual({});
    await expect(addCronJob(state)).resolves.toEqual({ saved: false });
    expect(state.cronFieldErrors.cronExpr).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  },
);
