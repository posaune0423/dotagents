"""Group structural cues and redact excerpts without storing comment text."""

from hashlib import sha256
import re

from runtime import TEXT_SPACE, json_text, utf16_length


EVENT_ID = re.compile(r"e[1-9][0-9]{0,14}")
SPACE = f"[{re.escape(TEXT_SPACE)}]"
NONSPACE = f"[^{re.escape(TEXT_SPACE)}]"
LIST_LAYOUT = re.compile(rf"(?:^|(?<=[\n\r\u2028\u2029])){SPACE}*(?:[-*•]|[0-9]+[.)]){SPACE}+")
REDACTIONS = (
    (re.compile(r"```[\s\S]*?(?:```|\Z)"), "[code]"),
    (re.compile(r"`[^`\n]*`"), "[code]"),
    (re.compile(rf"(?<![A-Za-z0-9_])(?:https?://|file://|www\.){NONSPACE}+", re.IGNORECASE), "[link]"),
    (re.compile(r"[\w.+-]+@[\w.-]+\.[a-z]{2,}", re.ASCII | re.IGNORECASE), "[email]"),
    (re.compile(rf"(?<!{NONSPACE})(?:\.{{1,2}}/|~?/|[A-Za-z]:\\){NONSPACE}+"), "[path]"),
    (re.compile(r"\b[\w-]{24,}\b", re.ASCII), "[identifier]"),
    (re.compile(r"[0-9]{5,}"), "[number]"),
)


def prose_evidence(comments):
    substantial = [comment for comment in comments if isinstance(comment["id"], str)
                   and EVENT_ID.fullmatch(comment["id"]) and utf16_length(comment["text"].strip(TEXT_SPACE)) >= 32]
    if not substantial:
        return None
    latest = substantial[-1]["text"].strip(TEXT_SPACE)
    if LIST_LAYOUT.search(latest):
        layout = "list"
    else:
        layout = "multiline" if "\n" in latest else "paragraph"
    return {"shape": f"{min(len(substantial), 3)}:{layout}",
            "events": [comment["id"] for comment in substantial[-2:]]}


def prose_groups(rows):
    groups = {}
    for row in rows:
        if row["prose"]:
            groups.setdefault(row["prose"]["shape"], []).append(row)
    candidates = []
    for shape, group in groups.items():
        if len(group) < 2:
            continue
        group = sorted(group, key=lambda row: row["key"])
        selected = sorted(group, key=lambda row: row["closed"], reverse=True)[:6]
        refs = [row["key"][:24] for row in selected]
        evidence = [[row["key"], row["prose"]["events"]] for row in selected]
        identifier = sha256(json_text([shape, evidence]).encode()).hexdigest()[:24]
        candidates.append({"summary": {"id": identifier, "itemCount": len(group), "refs": refs}, "rows": selected})
    return candidates


def review_excerpts(comments, events):
    excerpts = []
    for comment in comments:
        if comment["id"] not in events:
            continue
        text = comment["text"]
        for pattern, replacement in REDACTIONS:
            text = pattern.sub(replacement, text)
        text = re.sub(SPACE + "+", " ", text).strip(" ")
        excerpts.append(text.encode("utf-16-le", "surrogatepass")[:800].decode("utf-16-le", "surrogatepass"))
    return excerpts
