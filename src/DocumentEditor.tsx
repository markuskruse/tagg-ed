import { Editor, Extension, JSONContent, Mark, Node } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";

import { DocumentParagraph, DocumentSpan } from "./project";

interface DocumentEditorProps {
  documentId: string;
  paragraphs: DocumentParagraph[];
  searchCaseSensitive: boolean;
  searchQuery: string;
  searchRegex: boolean;
  title: string;
  spellCheck: boolean;
  styles: EditorStyle[];
  onChange: (documentId: string, paragraphs: DocumentParagraph[]) => void;
  onOutlineChange: (documentId: string, entries: DocumentOutlineEntry[]) => void;
  onViewportChange: (top: number, height: number) => void;
}

export interface DocumentOutlineEntry {
  paragraphIndex: number;
  style: string;
  text: string;
}

interface EditorStyle {
  name: string;
  type: "paragraph" | "character";
  definition: {
    basedOn: string | null;
    fontFamily: "serif" | "sans-serif" | "typewriter" | null;
    fontSize: number | null;
    bold: boolean | null;
    underline: boolean | null;
    nextStyle?: string | null;
    justification?: "left" | "right" | "center" | null;
    bullet?: boolean | null;
    numbering?: boolean | null;
    toc?: boolean | null;
    spaceBefore?: number | null;
    spaceAfter?: number | null;
    leftIndent?: number | null;
    rightIndent?: number | null;
    firstLineIndent?: number | null;
  };
}

export interface DocumentEditorHandle {
  applyStyle: (styleName: string, type: "paragraph" | "character") => boolean;
  assignParagraphStyleAndClearCharacterStyles: (styleName: string) => boolean;
  focusParagraph: (paragraphIndex: number) => boolean;
  goToSearchResult: (direction: "next" | "previous") => number | null;
  replaceNextSearchResult: (replacement: string) => boolean;
  replaceAllSearchResults: (replacement: string) => number;
  scrollToFraction: (fraction: number) => boolean;
}

const StyledParagraph = Node.create({
  name: "paragraph",
  group: "block",
  content: "inline*",
  addAttributes() {
    return {
      styleName: {
        default: "base",
        parseHTML: (element) => element.getAttribute("data-paragraph-style") ?? "base",
        renderHTML: (attributes) => ({ "data-paragraph-style": attributes.styleName }),
      },
      fontFamily: {
        default: "sans-serif",
        renderHTML: (attributes) => ({ style: `font-family: ${cssFontFamily(attributes.fontFamily)}` }),
      },
      fontSize: {
        default: 11,
        renderHTML: (attributes) => ({ style: `font-size: ${attributes.fontSize}pt` }),
      },
      bold: {
        default: false,
        renderHTML: (attributes) => ({ style: `font-weight: ${attributes.bold ? 700 : 400}` }),
      },
      underline: {
        default: false,
        renderHTML: (attributes) => ({ style: `text-decoration: ${attributes.underline ? "underline" : "none"}` }),
      },
      justification: {
        default: "left",
        renderHTML: (attributes) => ({ style: `text-align: ${attributes.justification}` }),
      },
      bullet: {
        default: false,
        renderHTML: (attributes) => ({ "data-bullet": String(Boolean(attributes.bullet)) }),
      },
      numbering: {
        default: false,
        renderHTML: (attributes) => ({ "data-numbering": String(Boolean(attributes.numbering)) }),
      },
      listNumber: {
        default: 1,
        renderHTML: (attributes) => ({ "data-list-number": String(attributes.listNumber) }),
      },
      spaceBefore: { default: 0 },
      spaceAfter: { default: 0 },
      effectiveSpaceBefore: {
        default: 0,
        renderHTML: (attributes) => ({ style: `margin-top: ${attributes.effectiveSpaceBefore}pt` }),
      },
      effectiveSpaceAfter: {
        default: 0,
        renderHTML: (attributes) => ({ style: `margin-bottom: ${attributes.effectiveSpaceAfter}pt` }),
      },
      leftIndent: {
        default: 0,
        renderHTML: (attributes) => ({ style: `--paragraph-left-indent: ${attributes.leftIndent}pt` }),
      },
      rightIndent: {
        default: 0,
        renderHTML: (attributes) => ({ style: `--paragraph-right-indent: ${attributes.rightIndent}pt` }),
      },
      firstLineIndent: {
        default: 0,
        renderHTML: (attributes) => ({ style: `--paragraph-first-line-indent: ${attributes.firstLineIndent}pt` }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "p" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["p", HTMLAttributes, 0];
  },
});

const CharacterStyle = Mark.create({
  name: "characterStyle",
  addAttributes() {
    return {
      styleName: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-character-style"),
        renderHTML: (attributes) => ({ "data-character-style": attributes.styleName }),
      },
      fontFamily: {
        default: "sans-serif",
        renderHTML: (attributes) => ({ style: `font-family: ${cssFontFamily(attributes.fontFamily)}` }),
      },
      fontSize: {
        default: null,
        renderHTML: (attributes) =>
          typeof attributes.fontSize === "number" ? { style: `font-size: ${attributes.fontSize}pt` } : {},
      },
      bold: {
        default: false,
        renderHTML: (attributes) => ({ style: `font-weight: ${attributes.bold ? 700 : 400}` }),
      },
      underline: {
        default: false,
        renderHTML: (attributes) => ({ style: `text-decoration: ${attributes.underline ? "underline" : "none"}` }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-character-style]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes, 0];
  },
});

const SpanBackgrounds = Extension.create({
  name: "spanBackgrounds",
  addProseMirrorPlugins() {
    const pluginKey = new PluginKey<DecorationSet>("spanBackgrounds");
    const createDecorations = (document: Parameters<typeof DecorationSet.create>[0]) => {
      const decorations: Decoration[] = [];

      document.descendants((node, position) => {
        if (node.type.name !== "paragraph") return true;
        const spans: Array<{ from: number; to: number }> = [];
        node.descendants((child, offset) => {
          if (child.isText) {
            spans.push({ from: position + 1 + offset, to: position + 1 + offset + child.nodeSize });
          }
          return true;
        });
        if (spans.length > 1) {
          spans.forEach((span, index) => {
            if (index % 2 === 0) {
              decorations.push(
                Decoration.inline(span.from, span.to, {
                  class: "document-span-odd",
                  "data-span-number": String(index + 1),
                }),
              );
            }
          });
        }
        return false;
      });

      return DecorationSet.create(document, decorations);
    };

    return [
      new Plugin({
        key: pluginKey,
        state: {
          init: (_, state) => createDecorations(state.doc),
          apply: (transaction, decorations) =>
            transaction.docChanged ? createDecorations(transaction.doc) : decorations.map(transaction.mapping, transaction.doc),
        },
        props: {
          decorations: (state) => pluginKey.getState(state) ?? null,
        },
      }),
    ];
  },
});

const VisibleTabs = Extension.create({
  name: "visibleTabs",
  addKeyboardShortcuts() {
    return {
      Tab: () => {
        const { state, view } = this.editor;
        view.dispatch(state.tr.insertText("\t").scrollIntoView());
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    const pluginKey = new PluginKey<DecorationSet>("visibleTabs");
    const createDecorations = (document: Parameters<typeof DecorationSet.create>[0]) => {
      const decorations: Decoration[] = [];
      document.descendants((node, position) => {
        if (!node.isText || !node.text) return true;
        for (let index = node.text.indexOf("\t"); index !== -1; index = node.text.indexOf("\t", index + 1)) {
          decorations.push(
            Decoration.inline(position + index, position + index + 1, {
              class: "document-tab-character",
            }),
          );
        }
        return true;
      });
      return DecorationSet.create(document, decorations);
    };

    return [
      new Plugin({
        key: pluginKey,
        state: {
          init: (_, state) => createDecorations(state.doc),
          apply: (transaction, decorations) =>
            transaction.docChanged
              ? createDecorations(transaction.doc)
              : decorations.map(transaction.mapping, transaction.doc),
        },
        props: {
          decorations: (state) => pluginKey.getState(state) ?? null,
        },
      }),
    ];
  },
});

interface SearchHighlightState {
  activeFrom: number | null;
  activeTo: number | null;
  caseSensitive: boolean;
  query: string;
  regex: boolean;
  decorations: DecorationSet;
}

interface SearchHighlightOptions {
  activeFrom: number | null;
  activeTo: number | null;
  caseSensitive: boolean;
  query: string;
  regex: boolean;
}

const searchHighlightsKey = new PluginKey<SearchHighlightState>("searchHighlights");

const SearchHighlights = Extension.create({
  name: "searchHighlights",
  addProseMirrorPlugins() {
    return [
      new Plugin<SearchHighlightState>({
        key: searchHighlightsKey,
        state: {
          init: () => ({ activeFrom: null, activeTo: null, caseSensitive: false, query: "", regex: false, decorations: DecorationSet.empty }),
          apply: (transaction, current) => {
            const nextOptions = transaction.getMeta(searchHighlightsKey) as SearchHighlightOptions | undefined;
            const caseSensitive = nextOptions?.caseSensitive ?? current.caseSensitive;
            const query = nextOptions?.query ?? current.query;
            const regex = nextOptions?.regex ?? current.regex;
            const activeFrom = nextOptions
              ? nextOptions.activeFrom
              : current.activeFrom === null ? null : transaction.mapping.map(current.activeFrom);
            const activeTo = nextOptions
              ? nextOptions.activeTo
              : current.activeTo === null ? null : transaction.mapping.map(current.activeTo);
            if (nextOptions !== undefined || transaction.docChanged) {
              return {
                activeFrom,
                activeTo,
                caseSensitive,
                query,
                regex,
                decorations: createSearchHighlights(transaction.doc, query, caseSensitive, regex, activeFrom, activeTo),
              };
            }
            return {
              activeFrom,
              activeTo,
              caseSensitive,
              query,
              regex,
              decorations: current.decorations.map(transaction.mapping, transaction.doc),
            };
          },
        },
        props: {
          decorations: (state) => searchHighlightsKey.getState(state)?.decorations ?? null,
        },
      }),
    ];
  },
});

const NumberedParagraphs = Extension.create({
  name: "numberedParagraphs",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((transaction) => transaction.docChanged)) return null;
          let listNumber = 0;
          let transaction = newState.tr;

          newState.doc.forEach((node, offset) => {
            if (node.type.name !== "paragraph") return;
            if (node.attrs.numbering) {
              listNumber += 1;
              if (node.attrs.listNumber !== listNumber) {
                transaction = transaction.setNodeMarkup(offset, undefined, {
                  ...node.attrs,
                  listNumber,
                });
              }
            } else {
              listNumber = 0;
            }
          });

          return transaction.docChanged ? transaction : null;
        },
      }),
    ];
  },
});

const ParagraphSpacing = Extension.create({
  name: "paragraphSpacing",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((transaction) => transaction.docChanged)) return null;
          let previousSpaceAfter = 0;
          let paragraphIndex = 0;
          const paragraphCount = newState.doc.childCount;
          let transaction = newState.tr;

          newState.doc.forEach((node, offset) => {
            if (node.type.name !== "paragraph") return;
            const spaceBefore = typeof node.attrs.spaceBefore === "number" ? node.attrs.spaceBefore : 0;
            const spaceAfter = typeof node.attrs.spaceAfter === "number" ? node.attrs.spaceAfter : 0;
            const effectiveSpaceBefore =
              paragraphIndex === 0 ? 0 : Math.max(previousSpaceAfter, spaceBefore);
            const effectiveSpaceAfter = paragraphIndex === paragraphCount - 1 ? spaceAfter : 0;
            if (
              node.attrs.effectiveSpaceBefore !== effectiveSpaceBefore ||
              node.attrs.effectiveSpaceAfter !== effectiveSpaceAfter
            ) {
              transaction = transaction.setNodeMarkup(offset, undefined, {
                ...node.attrs,
                effectiveSpaceBefore,
                effectiveSpaceAfter,
              });
            }
            previousSpaceAfter = spaceAfter;
            paragraphIndex += 1;
          });

          return transaction.docChanged ? transaction : null;
        },
      }),
    ];
  },
});

export const DocumentEditor = forwardRef<DocumentEditorHandle, DocumentEditorProps>(function DocumentEditor(
  { documentId, paragraphs, searchCaseSensitive, searchQuery, searchRegex, title, spellCheck, styles, onChange, onOutlineChange, onViewportChange },
  ref,
) {
  const loaded = useRef(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const fontSizes = useMemo(() => resolveFontSizes(styles), [styles]);
  const fontFamilies = useMemo(() => resolveFontFamilies(styles), [styles]);
  const bolds = useMemo(() => resolveBold(styles), [styles]);
  const underlines = useMemo(() => resolveUnderline(styles), [styles]);
  const nextStyles = useMemo(() => resolveNextStyles(styles), [styles]);
  const bullets = useMemo(() => resolveBullets(styles), [styles]);
  const numbering = useMemo(() => resolveNumbering(styles), [styles]);
  const justifications = useMemo(() => resolveJustifications(styles), [styles]);
  const spacesBefore = useMemo(() => resolveNumberProperty(styles, "spaceBefore", 0), [styles]);
  const spacesAfter = useMemo(() => resolveNumberProperty(styles, "spaceAfter", 0), [styles]);
  const leftIndents = useMemo(() => resolveNumberProperty(styles, "leftIndent", 0), [styles]);
  const rightIndents = useMemo(() => resolveNumberProperty(styles, "rightIndent", 0), [styles]);
  const firstLineIndents = useMemo(() => resolveNumberProperty(styles, "firstLineIndent", 0), [styles]);
  const tocStyles = useMemo(() => resolveTocStyles(styles), [styles]);
  const documentIdRef = useRef(documentId);
  const changeRef = useRef(onChange);
  const outlineChangeRef = useRef(onOutlineChange);
  const tocStylesRef = useRef(tocStyles);
  documentIdRef.current = documentId;
  changeRef.current = onChange;
  outlineChangeRef.current = onOutlineChange;
  tocStylesRef.current = tocStyles;
  const publishOutline = (paragraphs: DocumentParagraph[]) => {
    const entries = paragraphs.flatMap((paragraph, paragraphIndex) =>
      tocStylesRef.current.get(paragraph.style)
        ? [{
            paragraphIndex,
            style: paragraph.style,
            text: paragraph.text.map((span) => span.text).join("").trim() || "Empty paragraph",
          }]
        : [],
    );
    outlineChangeRef.current(documentIdRef.current, entries);
  };
  const styleBehavior = useRef({
    fontSizes,
    fontFamilies,
    bolds,
    underlines,
    nextStyles,
    bullets,
    numbering,
    justifications,
    spacesBefore,
    spacesAfter,
    leftIndents,
    rightIndents,
    firstLineIndents,
  });
  styleBehavior.current = {
    fontSizes,
    fontFamilies,
    bolds,
    underlines,
    nextStyles,
    bullets,
    numbering,
    justifications,
    spacesBefore,
    spacesAfter,
    leftIndents,
    rightIndents,
    firstLineIndents,
  };
  const nextStyleOnEnter = useMemo(
    () =>
      Extension.create({
        name: "nextStyleOnEnter",
        addKeyboardShortcuts() {
          return {
            Enter: () => {
              const { selection } = this.editor.state;
              const { $from } = selection;
              if (!selection.empty || $from.parent.type.name !== "paragraph") return false;

              const textAfterCursor = $from.parent.textBetween(
                $from.parentOffset,
                $from.parent.content.size,
                "\n",
                "\n",
              );
              if (textAfterCursor.trim().length > 0) return false;

              const currentStyle =
                typeof $from.parent.attrs.styleName === "string" ? $from.parent.attrs.styleName : "base";
              const nextStyle = styleBehavior.current.nextStyles.get(currentStyle) ?? currentStyle;
              const fontSize = styleBehavior.current.fontSizes.get(nextStyle) ?? 11;
              const fontFamily = styleBehavior.current.fontFamilies.get(nextStyle) ?? "sans-serif";
              const bold = styleBehavior.current.bolds.get(nextStyle) ?? false;
              const underline = styleBehavior.current.underlines.get(nextStyle) ?? false;
              const bullet = styleBehavior.current.bullets.get(nextStyle) ?? false;
              const isNumbered = styleBehavior.current.numbering.get(nextStyle) ?? false;
              const justification = styleBehavior.current.justifications.get(nextStyle) ?? "left";
              const spaceBefore = styleBehavior.current.spacesBefore.get(nextStyle) ?? 0;
              const spaceAfter = styleBehavior.current.spacesAfter.get(nextStyle) ?? 0;
              const leftIndent = styleBehavior.current.leftIndents.get(nextStyle) ?? 0;
              const rightIndent = styleBehavior.current.rightIndents.get(nextStyle) ?? 0;
              const firstLineIndent = styleBehavior.current.firstLineIndents.get(nextStyle) ?? 0;

              return this.editor
                .chain()
                .splitBlock()
                .updateAttributes("paragraph", {
                  styleName: nextStyle,
                  fontFamily,
                  fontSize,
                  bold,
                  underline,
                  bullet,
                  numbering: isNumbered,
                  justification,
                  spaceBefore,
                  spaceAfter,
                  leftIndent,
                  rightIndent,
                  firstLineIndent,
                })
                .run();
            },
          };
        },
      }),
    [],
  );

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        paragraph: false,
        heading: false,
        blockquote: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        codeBlock: false,
        horizontalRule: false,
        hardBreak: false,
        bold: false,
        italic: false,
        strike: false,
        code: false,
      }),
      StyledParagraph,
      CharacterStyle,
      SpanBackgrounds,
      VisibleTabs,
      SearchHighlights,
      NumberedParagraphs,
      ParagraphSpacing,
      nextStyleOnEnter,
    ],
    content: { type: "doc", content: [{ type: "paragraph", attrs: { styleName: "base" } }] },
    editorProps: {
      attributes: {
        "aria-label": `Edit ${title}`,
        class: "document-content",
        spellcheck: String(spellCheck),
      },
    },
    onUpdate({ editor: currentEditor }) {
      if (!loaded.current) return;
      const paragraphs = fromEditorDocument(currentEditor.getJSON());
      publishOutline(paragraphs);
      changeRef.current(documentIdRef.current, paragraphs);
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.view.dom.spellcheck = spellCheck;
    editor.view.dom.setAttribute("spellcheck", String(spellCheck));
  }, [editor, spellCheck]);

  useEffect(() => {
    const frame = frameRef.current;
    const content = frame?.querySelector<HTMLElement>(".document-content");
    const scrollContainer = frame?.closest<HTMLElement>(".editor-surface");
    if (!content || !scrollContainer) return;

    const reportViewport = () => {
      const contentRect = content.getBoundingClientRect();
      const viewportRect = scrollContainer.getBoundingClientRect();
      const visibleTop = Math.max(0, viewportRect.top - contentRect.top);
      const visibleBottom = Math.min(contentRect.height, viewportRect.bottom - contentRect.top);
      const top = Math.min(1, visibleTop / contentRect.height);
      const height = Math.max(0, visibleBottom - visibleTop) / contentRect.height;
      onViewportChange(top, height);
    };

    const resizeObserver = new ResizeObserver(reportViewport);
    resizeObserver.observe(content);
    resizeObserver.observe(scrollContainer);
    scrollContainer.addEventListener("scroll", reportViewport, { passive: true });
    reportViewport();

    return () => {
      resizeObserver.disconnect();
      scrollContainer.removeEventListener("scroll", reportViewport);
    };
  }, [documentId, editor, onViewportChange]);

  useLayoutEffect(() => {
    if (!editor) return;
    editor.view.dispatch(editor.state.tr.setMeta(searchHighlightsKey, {
      activeFrom: null,
      activeTo: null,
      caseSensitive: searchCaseSensitive,
      query: searchQuery,
      regex: searchRegex,
    } satisfies SearchHighlightOptions));
  }, [editor, searchCaseSensitive, searchQuery, searchRegex]);

  useEffect(() => {
    if (!editor || !loaded.current) return;
    publishOutline(fromEditorDocument(editor.getJSON()));
  }, [editor, tocStyles]);

  useImperativeHandle(
    ref,
    () => ({
      applyStyle(styleName: string, type: "paragraph" | "character") {
        if (!editor) return false;
        const fontSize = fontSizes.get(styleName) ?? 11;
        const fontFamily = fontFamilies.get(styleName) ?? "sans-serif";
        const bold = bolds.get(styleName) ?? false;
        const underline = underlines.get(styleName) ?? false;
        const bullet = bullets.get(styleName) ?? false;
        const isNumbered = numbering.get(styleName) ?? false;
        const justification = justifications.get(styleName) ?? "left";
        const spaceBefore = spacesBefore.get(styleName) ?? 0;
        const spaceAfter = spacesAfter.get(styleName) ?? 0;
        const leftIndent = leftIndents.get(styleName) ?? 0;
        const rightIndent = rightIndents.get(styleName) ?? 0;
        const firstLineIndent = firstLineIndents.get(styleName) ?? 0;
        if (type === "paragraph") {
          return editor
            .chain()
            .focus()
            .updateAttributes("paragraph", {
              styleName,
              fontFamily,
              fontSize,
              bold,
              underline,
              bullet,
              numbering: isNumbered,
              justification,
              spaceBefore,
              spaceAfter,
              leftIndent,
              rightIndent,
              firstLineIndent,
            })
            .run();
        }

        const { selection } = editor.state;
        if (!selection.empty) {
          return editor
            .chain()
            .focus()
            .setMark("characterStyle", { styleName, fontFamily, fontSize, bold, underline })
            .run();
        }

        const { $from } = selection;
        if ($from.parent.type.name !== "paragraph") return false;
        const word = findCurrentWord($from.parent.textContent, $from.parentOffset);
        if (!word) return false;
        const from = $from.start() + word.from;
        const to = $from.start() + word.to;
        const characterStyle = editor.state.schema.marks.characterStyle;
        if (!characterStyle) return false;
        const transaction = editor.state.tr
          .removeMark(from, to, characterStyle)
          .addMark(from, to, characterStyle.create({ styleName, fontFamily, fontSize, bold, underline }))
          .setSelection(TextSelection.create(editor.state.doc, selection.from));
        editor.view.dispatch(transaction);
        editor.view.focus();
        return true;
      },
      assignParagraphStyleAndClearCharacterStyles(styleName: string) {
        if (!editor) return false;
        const { $from } = editor.state.selection;
        let paragraphDepth = $from.depth;
        while (paragraphDepth > 0 && $from.node(paragraphDepth).type.name !== "paragraph") {
          paragraphDepth -= 1;
        }
        if (paragraphDepth === 0) return false;

        const paragraph = $from.node(paragraphDepth);
        const paragraphPosition = $from.before(paragraphDepth);
        const contentStart = paragraphPosition + 1;
        const contentEnd = contentStart + paragraph.content.size;
        const fontSize = fontSizes.get(styleName) ?? 11;
        const fontFamily = fontFamilies.get(styleName) ?? "sans-serif";
        const bold = bolds.get(styleName) ?? false;
        const underline = underlines.get(styleName) ?? false;
        const bullet = bullets.get(styleName) ?? false;
        const isNumbered = numbering.get(styleName) ?? false;
        const justification = justifications.get(styleName) ?? "left";
        const spaceBefore = spacesBefore.get(styleName) ?? 0;
        const spaceAfter = spacesAfter.get(styleName) ?? 0;
        const leftIndent = leftIndents.get(styleName) ?? 0;
        const rightIndent = rightIndents.get(styleName) ?? 0;
        const firstLineIndent = firstLineIndents.get(styleName) ?? 0;
        let transaction = editor.state.tr.setNodeMarkup(paragraphPosition, undefined, {
          ...paragraph.attrs,
          styleName,
          fontFamily,
          fontSize,
          bold,
          underline,
          bullet,
          numbering: isNumbered,
          justification,
          spaceBefore,
          spaceAfter,
          leftIndent,
          rightIndent,
          firstLineIndent,
        });
        const characterStyle = editor.state.schema.marks.characterStyle;
        if (characterStyle && contentEnd > contentStart) {
          transaction = transaction.removeMark(contentStart, contentEnd, characterStyle);
        }
        editor.view.dispatch(transaction);
        editor.commands.focus();
        return true;
      },
      focusParagraph(paragraphIndex: number) {
        if (!editor || paragraphIndex < 0) return false;
        let targetOffset: number | null = null;
        let currentIndex = 0;
        editor.state.doc.forEach((node, offset) => {
          if (node.type.name !== "paragraph") return;
          if (currentIndex === paragraphIndex) targetOffset = offset;
          currentIndex += 1;
        });
        if (targetOffset === null) return false;

        const selection = TextSelection.near(editor.state.doc.resolve(targetOffset + 1));
        editor.view.dispatch(editor.state.tr.setSelection(selection));
        editor.view.focus();
        const paragraphElement = editor.view.nodeDOM(targetOffset);
        if (paragraphElement instanceof HTMLElement) {
          window.requestAnimationFrame(() => {
            const scrollContainer = paragraphElement.closest(".editor-surface");
            if (!(scrollContainer instanceof HTMLElement)) return;
            const paragraphTop = paragraphElement.getBoundingClientRect().top;
            const containerTop = scrollContainer.getBoundingClientRect().top;
            scrollContainer.scrollTop += paragraphTop - containerTop;
          });
        }
        return true;
      },
      goToSearchResult(direction: "next" | "previous") {
        if (!editor) return null;
        const matches = findSearchMatches(editor.state.doc, searchQuery, searchCaseSensitive, searchRegex);
        if (!matches.length) return null;
        const selectionStart = editor.state.selection.from;
        let index: number;
        if (direction === "next") {
          const nextIndex = matches.findIndex((match) => match.from > selectionStart);
          index = nextIndex >= 0 ? nextIndex : 0;
        } else {
          let previousIndex = -1;
          for (let candidate = matches.length - 1; candidate >= 0; candidate -= 1) {
            if (matches[candidate].from < selectionStart) {
              previousIndex = candidate;
              break;
            }
          }
          index = previousIndex >= 0 ? previousIndex : matches.length - 1;
        }
        const match = matches[index];
        editor.view.dispatch(editor.state.tr
          .setSelection(TextSelection.create(editor.state.doc, match.from))
          .setMeta(searchHighlightsKey, {
            activeFrom: match.from,
            activeTo: match.to,
            caseSensitive: searchCaseSensitive,
            query: searchQuery,
            regex: searchRegex,
          } satisfies SearchHighlightOptions)
          .scrollIntoView());
        editor.view.focus();
        scrollEditorPositionIntoView(editor, match.from);
        return index;
      },
      replaceNextSearchResult(replacement: string) {
        if (!editor) return false;
        const matches = findSearchMatches(editor.state.doc, searchQuery, searchCaseSensitive, searchRegex);
        if (!matches.length) return false;
        const { from } = editor.state.selection;
        const highlightState = searchHighlightsKey.getState(editor.state);
        const selectedIndex = matches.findIndex(
          (match) => match.from === highlightState?.activeFrom && match.to === highlightState.activeTo,
        );
        const nextIndex = matches.findIndex((match) => match.from > from);
        const replaceIndex = selectedIndex >= 0 ? selectedIndex : nextIndex >= 0 ? nextIndex : 0;
        const match = matches[replaceIndex];
        let transaction = editor.state.tr.insertText(replacement, match.from, match.to);
        if (matches.length > 1) {
          const followingMatch = matches[(replaceIndex + 1) % matches.length];
          const followingFrom = transaction.mapping.map(followingMatch.from);
          const followingTo = transaction.mapping.map(followingMatch.to);
          transaction = transaction.setSelection(
            TextSelection.create(transaction.doc, followingFrom),
          ).setMeta(searchHighlightsKey, {
            activeFrom: followingFrom,
            activeTo: followingTo,
            caseSensitive: searchCaseSensitive,
            query: searchQuery,
            regex: searchRegex,
          } satisfies SearchHighlightOptions);
        } else {
          transaction = transaction.setMeta(searchHighlightsKey, {
            activeFrom: null,
            activeTo: null,
            caseSensitive: searchCaseSensitive,
            query: searchQuery,
            regex: searchRegex,
          } satisfies SearchHighlightOptions);
        }
        editor.view.dispatch(transaction.scrollIntoView());
        editor.view.focus();
        if (matches.length > 1) {
          const followingMatch = matches[(replaceIndex + 1) % matches.length];
          scrollEditorPositionIntoView(editor, transaction.mapping.map(followingMatch.from));
        }
        return true;
      },
      replaceAllSearchResults(replacement: string) {
        if (!editor) return 0;
        const matches = findSearchMatches(editor.state.doc, searchQuery, searchCaseSensitive, searchRegex);
        if (!matches.length) return 0;
        let transaction = editor.state.tr;
        for (let index = matches.length - 1; index >= 0; index -= 1) {
          const match = matches[index];
          transaction = transaction.insertText(replacement, match.from, match.to);
        }
        editor.view.dispatch(transaction.scrollIntoView());
        editor.view.focus();
        return matches.length;
      },
      scrollToFraction(fraction: number) {
        const frame = frameRef.current;
        const content = frame?.querySelector<HTMLElement>(".document-content");
        const scrollContainer = frame?.closest<HTMLElement>(".editor-surface");
        if (!content || !scrollContainer) return false;
        const contentRect = content.getBoundingClientRect();
        const viewportRect = scrollContainer.getBoundingClientRect();
        const contentTop = contentRect.top - viewportRect.top + scrollContainer.scrollTop;
        const target = contentTop + Math.max(0, Math.min(1, fraction)) * contentRect.height
          - scrollContainer.clientHeight / 2;
        scrollContainer.scrollTop = Math.max(
          0,
          Math.min(target, scrollContainer.scrollHeight - scrollContainer.clientHeight),
        );
        return true;
      },
    }),
    [
      bullets,
      bolds,
      editor,
      firstLineIndents,
      fontFamilies,
      fontSizes,
      justifications,
      leftIndents,
      numbering,
      rightIndents,
      searchCaseSensitive,
      searchQuery,
      searchRegex,
      spacesAfter,
      spacesBefore,
      underlines,
    ],
  );

  useEffect(() => {
    if (!editor || !loaded.current) return;
    let transaction = editor.state.tr;

    editor.state.doc.descendants((node, position) => {
      if (node.type.name === "paragraph") {
        const styleName = typeof node.attrs.styleName === "string" ? node.attrs.styleName : "base";
        const fontSize = fontSizes.get(styleName) ?? 11;
        const fontFamily = fontFamilies.get(styleName) ?? "sans-serif";
        const bold = bolds.get(styleName) ?? false;
        const underline = underlines.get(styleName) ?? false;
        const bullet = bullets.get(styleName) ?? false;
        const isNumbered = numbering.get(styleName) ?? false;
        const justification = justifications.get(styleName) ?? "left";
        const spaceBefore = spacesBefore.get(styleName) ?? 0;
        const spaceAfter = spacesAfter.get(styleName) ?? 0;
        const leftIndent = leftIndents.get(styleName) ?? 0;
        const rightIndent = rightIndents.get(styleName) ?? 0;
        const firstLineIndent = firstLineIndents.get(styleName) ?? 0;
        if (
          node.attrs.fontFamily !== fontFamily ||
          node.attrs.fontSize !== fontSize ||
          node.attrs.bold !== bold ||
          node.attrs.underline !== underline ||
          node.attrs.bullet !== bullet ||
          node.attrs.numbering !== isNumbered ||
          node.attrs.justification !== justification ||
          node.attrs.spaceBefore !== spaceBefore ||
          node.attrs.spaceAfter !== spaceAfter
          || node.attrs.leftIndent !== leftIndent
          || node.attrs.rightIndent !== rightIndent
          || node.attrs.firstLineIndent !== firstLineIndent
        ) {
          transaction = transaction.setNodeMarkup(position, undefined, {
            ...node.attrs,
            fontFamily,
            fontSize,
            bold,
            underline,
            bullet,
            numbering: isNumbered,
            justification,
            spaceBefore,
            spaceAfter,
            leftIndent,
            rightIndent,
            firstLineIndent,
          });
        }
      }

      if (node.isText) {
        const mark = node.marks.find((candidate) => candidate.type.name === "characterStyle");
        const styleName = mark?.attrs.styleName;
        if (mark && typeof styleName === "string") {
          const fontSize = fontSizes.get(styleName) ?? 11;
          const fontFamily = fontFamilies.get(styleName) ?? "sans-serif";
          const bold = bolds.get(styleName) ?? false;
          const underline = underlines.get(styleName) ?? false;
          if (
            mark.attrs.fontFamily !== fontFamily ||
            mark.attrs.fontSize !== fontSize ||
            mark.attrs.bold !== bold ||
            mark.attrs.underline !== underline
          ) {
            transaction = transaction.removeMark(position, position + node.nodeSize, mark);
            transaction = transaction.addMark(
              position,
              position + node.nodeSize,
              mark.type.create({ ...mark.attrs, fontFamily, fontSize, bold, underline }),
            );
          }
        }
      }
    });

    if (transaction.docChanged) editor.view.dispatch(transaction);
  }, [
    bullets,
    bolds,
    editor,
    firstLineIndents,
    fontFamilies,
    fontSizes,
    justifications,
    leftIndents,
    numbering,
    rightIndents,
    spacesAfter,
    spacesBefore,
    underlines,
  ]);

  useEffect(() => {
    loaded.current = false;
    if (!editor) return;
    editor.commands.setContent(
      toEditorDocument(
        paragraphs,
        fontFamilies,
        fontSizes,
        bolds,
        underlines,
        bullets,
        numbering,
        justifications,
        spacesBefore,
        spacesAfter,
        leftIndents,
        rightIndents,
        firstLineIndents,
      ),
      { emitUpdate: false },
    );
    publishOutline(paragraphs);
    loaded.current = true;

    return () => {
      loaded.current = false;
    };
  }, [
    documentId,
    editor,
  ]);

  return (
    <div className="document-editor-frame" ref={frameRef}>
      <div className="paper document-paper">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
});

function createSearchHighlights(
  document: Parameters<typeof DecorationSet.create>[0],
  query: string,
  caseSensitive: boolean,
  regex: boolean,
  activeFrom: number | null,
  activeTo: number | null,
) {
  const decorations = findSearchMatches(document, query, caseSensitive, regex).map((match) =>
    Decoration.inline(match.from, match.to, {
      class: match.from === activeFrom && match.to === activeTo
        ? "document-search-current"
        : "document-search-match",
    }),
  );
  return DecorationSet.create(document, decorations);
}

function scrollEditorPositionIntoView(editor: Editor, position: number) {
  window.requestAnimationFrame(() => {
    const scrollContainer = editor.view.dom.closest(".editor-surface");
    if (!(scrollContainer instanceof HTMLElement)) return;
    const positionRect = editor.view.coordsAtPos(position);
    const containerRect = scrollContainer.getBoundingClientRect();
    const margin = 16;
    if (positionRect.top < containerRect.top + margin) {
      scrollContainer.scrollTop += positionRect.top - containerRect.top - margin;
    } else if (positionRect.bottom > containerRect.bottom - margin) {
      scrollContainer.scrollTop += positionRect.bottom - containerRect.bottom + margin;
    }
  });
}

function findSearchMatches(
  document: Parameters<typeof DecorationSet.create>[0],
  query: string,
  caseSensitive: boolean,
  regex: boolean,
) {
  const pattern = createSearchPattern(query, caseSensitive, regex);
  if (!pattern) return [];
  const matches: Array<{ from: number; to: number }> = [];
  document.descendants((node, position) => {
    if (node.type.name !== "paragraph") return true;
    for (const match of node.textContent.matchAll(pattern)) {
      if (match.index === undefined) continue;
      if (match[0].length === 0) continue;
      const from = position + 1 + match.index;
      matches.push({ from, to: from + match[0].length });
    }
    return false;
  });
  return matches;
}

function createSearchPattern(query: string, caseSensitive: boolean, regex: boolean) {
  const searchSource = regex ? query : query.trim();
  if (!searchSource) return null;
  try {
    return new RegExp(regex ? searchSource : escapeRegularExpression(searchSource), caseSensitive ? "gu" : "giu");
  } catch {
    return null;
  }
}

function escapeRegularExpression(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toEditorDocument(
  paragraphs: DocumentParagraph[],
  fontFamilies: Map<string, "serif" | "sans-serif" | "typewriter">,
  fontSizes: Map<string, number>,
  bolds: Map<string, boolean>,
  underlines: Map<string, boolean>,
  bullets: Map<string, boolean>,
  numbering: Map<string, boolean>,
  justifications: Map<string, "left" | "right" | "center">,
  spacesBefore: Map<string, number>,
  spacesAfter: Map<string, number>,
  leftIndents: Map<string, number>,
  rightIndents: Map<string, number>,
  firstLineIndents: Map<string, number>,
): JSONContent {
  let listNumber = 0;
  let previousSpaceAfter = 0;
  const sourceParagraphs = paragraphs.length ? paragraphs : [{ style: "base", text: [] }];
  return {
    type: "doc",
    content: sourceParagraphs.map((paragraph, index) => {
      const isNumbered = numbering.get(paragraph.style) ?? false;
      listNumber = isNumbered ? listNumber + 1 : 0;
      const spaceBefore = spacesBefore.get(paragraph.style) ?? 0;
      const spaceAfter = spacesAfter.get(paragraph.style) ?? 0;
      const effectiveSpaceBefore = index === 0 ? 0 : Math.max(previousSpaceAfter, spaceBefore);
      const effectiveSpaceAfter = index === sourceParagraphs.length - 1 ? spaceAfter : 0;
      const leftIndent = leftIndents.get(paragraph.style) ?? 0;
      const rightIndent = rightIndents.get(paragraph.style) ?? 0;
      const firstLineIndent = firstLineIndents.get(paragraph.style) ?? 0;
      previousSpaceAfter = spaceAfter;
      return {
        type: "paragraph",
        attrs: {
          styleName: paragraph.style,
          fontFamily: fontFamilies.get(paragraph.style) ?? "sans-serif",
          fontSize: fontSizes.get(paragraph.style) ?? 11,
          bold: bolds.get(paragraph.style) ?? false,
          underline: underlines.get(paragraph.style) ?? false,
          bullet: bullets.get(paragraph.style) ?? false,
          numbering: isNumbered,
          justification: justifications.get(paragraph.style) ?? "left",
          listNumber: listNumber || 1,
          spaceBefore,
          spaceAfter,
          effectiveSpaceBefore,
          effectiveSpaceAfter,
          leftIndent,
          rightIndent,
          firstLineIndent,
        },
      content: paragraph.text
        .filter((span) => span.text.length > 0)
        .map((span) => ({
          type: "text",
          text: span.text,
          marks: span.style
            ? [
                {
                  type: "characterStyle",
                  attrs: {
                    styleName: span.style,
                    fontFamily: fontFamilies.get(span.style) ?? "sans-serif",
                    fontSize: fontSizes.get(span.style) ?? 11,
                    bold: bolds.get(span.style) ?? false,
                    underline: underlines.get(span.style) ?? false,
                  },
                },
              ]
            : undefined,
        })),
      };
    }),
  };
}

function cssFontFamily(fontFamily: unknown) {
  if (fontFamily === "serif") return 'Georgia, "Times New Roman", serif';
  if (fontFamily === "typewriter") return '"Courier New", Courier, monospace';
  return 'Arial, Helvetica, sans-serif';
}

function resolveFontFamilies(styles: EditorStyle[]) {
  type FontFamily = "serif" | "sans-serif" | "typewriter";
  const byName = new Map(styles.map((style) => [style.name, style]));
  const resolved = new Map<string, FontFamily>();

  function resolve(styleName: string, visiting = new Set<string>()): FontFamily {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return "sans-serif";
    visiting.add(styleName);
    const style = byName.get(styleName);
    const fontFamily =
      style?.definition.fontFamily ??
      (style?.definition.basedOn ? resolve(style.definition.basedOn, visiting) : "sans-serif");
    resolved.set(styleName, fontFamily);
    return fontFamily;
  }

  for (const style of styles) resolve(style.name);
  return resolved;
}

function resolveFontSizes(styles: EditorStyle[]) {
  const byName = new Map(styles.map((style) => [style.name, style]));
  const resolved = new Map<string, number>();

  function resolve(styleName: string, visiting = new Set<string>()): number {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return 11;
    visiting.add(styleName);
    const style = byName.get(styleName);
    const fontSize =
      typeof style?.definition.fontSize === "number"
        ? style.definition.fontSize
        : style?.definition.basedOn
          ? resolve(style.definition.basedOn, visiting)
          : 11;
    resolved.set(styleName, fontSize);
    return fontSize;
  }

  for (const style of styles) resolve(style.name);
  return resolved;
}

function resolveBold(styles: EditorStyle[]) {
  const byName = new Map(styles.map((style) => [style.name, style]));
  const resolved = new Map<string, boolean>();

  function resolve(styleName: string, visiting = new Set<string>()): boolean {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return false;
    visiting.add(styleName);
    const style = byName.get(styleName);
    const bold =
      typeof style?.definition.bold === "boolean"
        ? style.definition.bold
        : style?.definition.basedOn
          ? resolve(style.definition.basedOn, visiting)
          : false;
    resolved.set(styleName, bold);
    return bold;
  }

  for (const style of styles) resolve(style.name);
  return resolved;
}

function resolveUnderline(styles: EditorStyle[]) {
  const byName = new Map(styles.map((style) => [style.name, style]));
  const resolved = new Map<string, boolean>();

  function resolve(styleName: string, visiting = new Set<string>()): boolean {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return false;
    visiting.add(styleName);
    const style = byName.get(styleName);
    const underline =
      typeof style?.definition.underline === "boolean"
        ? style.definition.underline
        : style?.definition.basedOn
          ? resolve(style.definition.basedOn, visiting)
          : false;
    resolved.set(styleName, underline);
    return underline;
  }

  for (const style of styles) resolve(style.name);
  return resolved;
}

function resolveNextStyles(styles: EditorStyle[]) {
  const paragraphStyles = styles.filter((style) => style.type === "paragraph");
  const byName = new Map(paragraphStyles.map((style) => [style.name, style]));
  const resolved = new Map<string, string>();

  function resolve(styleName: string, visiting = new Set<string>()): string {
    const cached = resolved.get(styleName);
    if (cached) return cached;
    if (visiting.has(styleName)) return styleName;
    visiting.add(styleName);
    const style = byName.get(styleName);
    const nextStyle =
      typeof style?.definition.nextStyle === "string"
        ? style.definition.nextStyle
        : style?.definition.basedOn
          ? resolve(style.definition.basedOn, visiting)
          : styleName;
    resolved.set(styleName, nextStyle);
    return nextStyle;
  }

  for (const style of paragraphStyles) resolve(style.name);
  return resolved;
}

function resolveBullets(styles: EditorStyle[]) {
  const paragraphStyles = styles.filter((style) => style.type === "paragraph");
  const byName = new Map(paragraphStyles.map((style) => [style.name, style]));
  const resolved = new Map<string, boolean>();

  function resolve(styleName: string, visiting = new Set<string>()): boolean {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return false;
    visiting.add(styleName);
    const style = byName.get(styleName);
    const bullet =
      typeof style?.definition.bullet === "boolean"
        ? style.definition.bullet
        : style?.definition.basedOn
          ? resolve(style.definition.basedOn, visiting)
          : false;
    resolved.set(styleName, bullet);
    return bullet;
  }

  for (const style of paragraphStyles) resolve(style.name);
  return resolved;
}

function resolveNumbering(styles: EditorStyle[]) {
  const paragraphStyles = styles.filter((style) => style.type === "paragraph");
  const byName = new Map(paragraphStyles.map((style) => [style.name, style]));
  const resolved = new Map<string, boolean>();

  function resolve(styleName: string, visiting = new Set<string>()): boolean {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return false;
    visiting.add(styleName);
    const style = byName.get(styleName);
    const isNumbered =
      typeof style?.definition.numbering === "boolean"
        ? style.definition.numbering
        : style?.definition.basedOn
          ? resolve(style.definition.basedOn, visiting)
          : false;
    resolved.set(styleName, isNumbered);
    return isNumbered;
  }

  for (const style of paragraphStyles) resolve(style.name);
  return resolved;
}

function resolveJustifications(styles: EditorStyle[]) {
  type Justification = "left" | "right" | "center";
  const paragraphStyles = styles.filter((style) => style.type === "paragraph");
  const byName = new Map(paragraphStyles.map((style) => [style.name, style]));
  const resolved = new Map<string, Justification>();

  function resolve(styleName: string, visiting = new Set<string>()): Justification {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return "left";
    visiting.add(styleName);
    const style = byName.get(styleName);
    const justification =
      style?.definition.justification ??
      (style?.definition.basedOn ? resolve(style.definition.basedOn, visiting) : "left");
    resolved.set(styleName, justification);
    return justification;
  }

  for (const style of paragraphStyles) resolve(style.name);
  return resolved;
}

function resolveTocStyles(styles: EditorStyle[]) {
  const paragraphStyles = styles.filter((style) => style.type === "paragraph");
  const byName = new Map(paragraphStyles.map((style) => [style.name, style]));
  const resolved = new Map<string, boolean>();

  function resolve(styleName: string, visiting = new Set<string>()): boolean {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return false;
    visiting.add(styleName);
    const style = byName.get(styleName);
    const toc =
      typeof style?.definition.toc === "boolean"
        ? style.definition.toc
        : style?.definition.basedOn
          ? resolve(style.definition.basedOn, visiting)
          : false;
    resolved.set(styleName, toc);
    return toc;
  }

  for (const style of paragraphStyles) resolve(style.name);
  return resolved;
}

function resolveNumberProperty(
  styles: EditorStyle[],
  property: "spaceBefore" | "spaceAfter" | "leftIndent" | "rightIndent" | "firstLineIndent",
  fallback: number,
) {
  const paragraphStyles = styles.filter((style) => style.type === "paragraph");
  const byName = new Map(paragraphStyles.map((style) => [style.name, style]));
  const resolved = new Map<string, number>();

  function resolve(styleName: string, visiting = new Set<string>()): number {
    const cached = resolved.get(styleName);
    if (cached !== undefined) return cached;
    if (visiting.has(styleName)) return fallback;
    visiting.add(styleName);
    const style = byName.get(styleName);
    const value = style?.definition[property];
    const result =
      typeof value === "number"
        ? value
        : style?.definition.basedOn
          ? resolve(style.definition.basedOn, visiting)
          : fallback;
    resolved.set(styleName, result);
    return result;
  }

  for (const style of paragraphStyles) resolve(style.name);
  return resolved;
}

function findCurrentWord(text: string, cursorOffset: number) {
  const wordPattern = /[\p{L}\p{M}\p{N}_’'-]+/gu;
  for (const match of text.matchAll(wordPattern)) {
    const from = match.index;
    const to = from + match[0].length;
    if (cursorOffset >= from && cursorOffset <= to) return { from, to };
  }
  return null;
}

function fromEditorDocument(document: JSONContent): DocumentParagraph[] {
  return (document.content ?? [])
    .filter((node) => node.type === "paragraph")
    .map((paragraph) => {
      const spans: DocumentSpan[] = (paragraph.content ?? [])
        .filter((node) => node.type === "text")
        .map((node) => {
          const characterStyle = node.marks?.find((mark) => mark.type === "characterStyle");
          const styleName = characterStyle?.attrs?.styleName;
          return typeof styleName === "string"
            ? { text: node.text ?? "", style: styleName }
            : { text: node.text ?? "" };
        });
      return {
        style: typeof paragraph.attrs?.styleName === "string" ? paragraph.attrs.styleName : "base",
        text: spans.length ? spans : [{ text: "" }],
      };
    });
}
