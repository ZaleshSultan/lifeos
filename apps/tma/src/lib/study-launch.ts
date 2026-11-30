export function isMoodleCourseId(value: string | null): value is string {
  return value !== null && /^[1-9]\d{0,15}$/.test(value);
}

/** Start parameters select a screen. The API independently authenticates every request. */
export function telegramStudyLaunch(url: URL, initData: string): URL | null {
  if (url.searchParams.has("screen")) return null;
  const param =
    new URLSearchParams(initData).get("start_param") ??
    url.searchParams.get("tgWebAppStartParam") ??
    new URLSearchParams(url.hash.slice(1)).get("tgWebAppStartParam") ??
    url.searchParams.get("startapp");
  const target = new URL(url);
  const courseId = param?.startsWith("report_") ? param.slice(7) : null;
  if (param === "lms") {
    target.searchParams.set("screen", "lms");
  } else if (param === "reports" || isMoodleCourseId(courseId)) {
    target.searchParams.set("screen", "study");
    target.searchParams.set("studyTab", "reports");
    if (courseId) target.searchParams.set("moodleCourseId", courseId);
    else target.searchParams.delete("moodleCourseId");
  } else {
    return null;
  }
  return target;
}
