import { loader } from 'fumadocs-core/source';
import { rehypeCodeDefaultOptions } from 'fumadocs-core/mdx-plugins';
import { metaSchema, pageSchema } from 'fumadocs-core/source/schema';
import { applyMdxPreset } from 'fumadocs-mdx/config';
import { defineDocs } from 'fumadocs-mdx/macro';
import rehypeKatex from 'rehype-katex';
import remarkMath from 'remark-math';
import { z } from 'zod';

// `content/` is assembled at build time by scripts/assemble-content.mjs from
// the repository's own documents; `source` is the repo path each page renders,
// written into its frontmatter by that script.
const docs = defineDocs({
    dir: 'content',
    docs: {
        schema: pageSchema.extend({
            source: z.string().optional(),
        }),
        // The sources are plain markdown (compiled as `md`, so braces and
        // angle brackets in prose stay literal). `$…$` in them is LaTeX.
        mdxOptions: applyMdxPreset({
            remarkPlugins: [remarkMath],
            rehypePlugins: [rehypeKatex],
            // Shiki stops coloring a line after 500 ms by default, so a busy
            // machine prints a code block in other colors than an idle one,
            // and two builds of one commit differ. 0 is no limit.
            rehypeCodeOptions: { ...rehypeCodeDefaultOptions, tokenizeTimeLimit: 0 },
        }),
        postprocess: {
            includeProcessedMarkdown: true,
        },
    },
    meta: {
        schema: metaSchema,
    },
});

// The files come in the order the content folder was listed, which a
// filesystem does not fix, so two machines index the search and walk the pages
// in two orders. Sorted by path, every build sees one order.
const files = docs.toFumadocsSource().files;

export const source = loader({
    baseUrl: '/',
    source: { files: [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) },
});
