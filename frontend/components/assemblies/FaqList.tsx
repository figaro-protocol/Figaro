import type { ProcessDesign } from "@figaro-protocol/sdk";

/** A process design's own questions and answers, in its designer's words. */
export function FaqList({ faq }: { faq: NonNullable<ProcessDesign["faq"]> }) {
    return (
        <dl className="space-y-4">
            {faq.map((entry, i) => (
                <div key={i}>
                    <dt className="text-base text-ink-heading font-medium">{entry.question}</dt>
                    <dd className="text-base text-ink-body leading-relaxed">{entry.answer}</dd>
                </div>
            ))}
        </dl>
    );
}
