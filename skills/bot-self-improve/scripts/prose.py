"""Group structural cues and redact excerpts without storing comment text."""

from hashlib import sha256
import re

from runtime import TEXT_SPACE, json_text, utf16_length


EVENT_ID = re.compile(r"e[1-9][0-9]{0,14}")
SPACE = f"[{re.escape(TEXT_SPACE)}]"
NONSPACE = f"[^{re.escape(TEXT_SPACE)}]"
LINE_BREAKS = "\n\r\u2028\u2029"
INLINE_SPACE = re.escape("".join(char for char in TEXT_SPACE if char not in LINE_BREAKS))
LIST_LAYOUT = re.compile(rf"(?:^|(?<=[{re.escape(LINE_BREAKS)}]))[{INLINE_SPACE}]*(?:[-*•]|[0-9]+[.)]){SPACE}")
PATH_BOUNDARY = TEXT_SPACE + "\"'()[]{}<>,;:=|!?、。〈〉《》「」『』【】（）［］，；：＝！？“”‘’"
NON_PATH_BOUNDARY = f"[^{re.escape(PATH_BOUNDARY)}]"
MAX_REVIEW_COMMENT = 4096
BACKTICK_CODE = re.compile(
    r"(?<!`)(?:"
    r"(?P<fence>`{3,}+)[\s\S]*?(?:(?<!`)(?P=fence)`*|\Z)"
    r"|(?P<span>`{1,2}+)(?!`)(?:"
    r"[\s\S]*?(?<!`)(?P=span)(?!`)"
    r"|[\s\S]*?(?<!`)(?P=span)`+"
    r")"
    r")"
)
REDACTIONS = (
    (BACKTICK_CODE, "[code]"),
    (re.compile(rf"(?<![A-Za-z0-9_])(?:https?://|file://|www\.){NONSPACE}+", re.IGNORECASE), "[link]"),
    (re.compile(r"[\w.+-]+@[\w.-]+\.[a-z]{2,}", re.ASCII | re.IGNORECASE), "[email]"),
    (re.compile(rf"(?:(?<!{NONSPACE})\.{{1,2}}/|(?<!{NON_PATH_BOUNDARY})(?:~?/|[A-Za-z]:\\)){NONSPACE}+"), "[path]"),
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
        if len(text) > MAX_REVIEW_COMMENT:
            excerpts.append("[omitted: comment too long]")
            continue
        for pattern, replacement in REDACTIONS:
            text = pattern.sub(replacement, text)
        text = re.sub(SPACE + "+", " ", text).strip(" ")
        excerpts.append(text.encode("utf-16-le", "surrogatepass")[:800].decode("utf-16-le", "surrogatepass"))
    return excerpts
