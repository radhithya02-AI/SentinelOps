"""Runbook retrieval: TF-IDF candidates, then a rerank on detected-signal mentions.

Only title, symptoms and steps are read. `Runbook.id`, `.scenario` and `.service` never affect
the score.
"""

import math
import re
from collections.abc import Sequence

from sklearn.feature_extraction.text import TfidfVectorizer

from ..schemas import AnomalyWindow, LogLevel, LogRecord, Runbook, RunbookMatch

# How runbook authors write each metric. Log signals carry their meaning in the messages.
SIGNAL_PHRASES = {
    "latency_p99_ms": ("latency", "p99"),
    "error_rate": ("error rate",),
    "thread_pool_utilization": ("thread pool",),
    "heap_used_ratio": ("heap",),
    "request_rate_rps": ("request rate",),
}


def _normalise(text: str) -> str:
    return re.sub(r"\d+", " ", text.replace("_", " ").lower())


class RunbookRetriever:
    def __init__(self, runbooks: Sequence[Runbook], rerank_weight: float = 0.15):
        if not runbooks:
            raise ValueError("no runbooks")
        self.runbooks = list(runbooks)
        self.rerank_weight = rerank_weight
        self.texts = [_normalise(" . ".join([r.title, *r.symptoms, *r.steps])) for r in runbooks]
        self.vectorizer = TfidfVectorizer(
            ngram_range=(1, 2), stop_words="english", sublinear_tf=True
        )
        self.matrix = self.vectorizer.fit_transform(self.texts)
        # A signal that most runbooks mention says little about which one applies.
        self.signal_idf = {
            name: math.log((1 + len(runbooks)) / (1 + sum(self._mentions(t, name) for t in self.texts))) + 1
            for name in SIGNAL_PHRASES
        }

    @staticmethod
    def _mentions(text: str, signal: str) -> bool:
        return any(_normalise(p) in text for p in SIGNAL_PHRASES[signal])

    def rank(
        self,
        windows: Sequence[AnomalyWindow],
        logs: Sequence[LogRecord],
        top_k: int = 3,
        candidates: int = 6,
    ) -> list[RunbookMatch]:
        """No anomaly windows means nothing to explain, so no candidates."""
        if not windows:
            return []
        runs = {w.correlation_id for w in windows}
        symptoms = [
            log.message
            for log in logs
            if log.level != LogLevel.INFO
            and log.correlation_id in runs
            and any(w.start <= log.ts <= w.end for w in windows)
        ]
        signals = sorted({s for w in windows for s in w.signals if s in SIGNAL_PHRASES})
        query = _normalise(" . ".join(symptoms + [SIGNAL_PHRASES[s][0] for s in signals]))
        similarity = (self.matrix @ self.vectorizer.transform([query]).T).toarray().ravel()

        order = sorted(range(len(self.runbooks)), key=lambda i: (-similarity[i], self.texts[i]))
        total = sum(self.signal_idf[s] for s in signals) or 1.0
        matches = []
        for i in order[:candidates]:
            matched = [s for s in signals if self._mentions(self.texts[i], s)]
            overlap = sum(self.signal_idf[s] for s in matched) / total
            matches.append(
                RunbookMatch(
                    runbook_id=self.runbooks[i].id,
                    title=self.runbooks[i].title,
                    score=round(float(similarity[i]) + self.rerank_weight * overlap, 4),
                    matched_signals=matched,
                )
            )
        return sorted(matches, key=lambda m: (-m.score, m.title))[:top_k]
