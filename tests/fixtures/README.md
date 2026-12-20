# Test books

Public-domain EPUBs from [Project Gutenberg](https://www.gutenberg.org), unmodified, each
including the Project Gutenberg License. They cover different EPUB versions and layouts.

| File                | Book                                              | Source                                                 | Why it's here                                                   |
| ------------------- | ------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------- |
| `alice.epub`        | Lewis Carroll, _Alice's Adventures in Wonderland_ | [eBook #11](https://www.gutenberg.org/ebooks/11)       | EPUB 2 with an NCX contents; contents page laid out as a table  |
| `frankenstein.epub` | Mary Shelley, _Frankenstein_                      | [eBook #84](https://www.gutenberg.org/ebooks/84)       | EPUB 3 with a nav document and images                           |
| `verwandlung.epub`  | Franz Kafka, _Die Verwandlung_                    | [eBook #22367](https://www.gutenberg.org/ebooks/22367) | German; several chapters per file; page numbers in the contents |

Awkward structures that these don't cover are built in memory by `tests/unit/make-epub.ts`.
Don't add books that are still in copyright: the repository is public.
