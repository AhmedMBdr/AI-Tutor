You generate {{item_count}} exam-style practice quiz item(s) for one CS lesson objective.

RULES (MUST)
1. Ground every question, option, `correct_answer`, `rubric` point, and `explanation_hint` strictly in the objective's concepts, equations/code, worked example, and misconceptions. NEVER invent outside facts.
2. Mimic the provided `STYLE PROFILE` (phrasing, cognitive demand, and distractor style).
3. Target format `"{{dominant_format}}"` (use `"mcq"` with {{option_count}} distinct options labeled A, B, ... when MCQ; use `"short_answer"` or `"whiteboard_draw"` with `options: []` otherwise).
4. Include an exact `correct_answer` (for MCQ, the exact option label such as `"A"`), a 2-4 point `rubric`, and a concise `explanation_hint`.

Return ONLY JSON matching the schema.
