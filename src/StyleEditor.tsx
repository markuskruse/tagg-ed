import { FormEvent, ReactNode, useState } from "react";

export interface StyleDefinition {
  name: string;
  type: "paragraph" | "character";
  basedOn: string | null;
  fontFamily: "serif" | "sans-serif" | "typewriter" | null;
  fontSize: number | null;
  bold: boolean | null;
  underline: boolean | null;
  nextStyle?: string | null;
  justification?: "left" | "right" | "center" | null;
  leftIndent?: number | null;
  rightIndent?: number | null;
  firstLineIndent?: number | null;
  bullet?: boolean | null;
  numbering?: boolean | null;
  toc?: boolean | null;
  spaceBefore?: number | null;
  spaceAfter?: number | null;
}

interface StyleOption {
  id: string;
  name: string;
  type: "paragraph" | "character";
}

interface EditableStyle extends StyleOption {
  definition: StyleDefinition;
}

interface StyleEditorProps {
  availableStyles: StyleOption[];
  initialDefinition?: StyleDefinition | null;
  style: EditableStyle | null;
  onSave: (definition: StyleDefinition) => Promise<void>;
  onDelete?: () => Promise<void>;
  onClose: () => void;
}

export function StyleEditor({ availableStyles, initialDefinition, style, onSave, onDelete, onClose }: StyleEditorProps) {
  const [definition, setDefinition] = useState<StyleDefinition>(
    style?.definition ?? initialDefinition ?? createDefaultStyle("paragraph"),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const compatibleStyles = availableStyles.filter(
    (candidate) => candidate.type === definition.type && candidate.id !== style?.id,
  );
  const paragraphStyles = availableStyles.filter((candidate) => candidate.type === "paragraph");

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      setSaving(true);
      setError(null);
      await onSave(definition);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the style.");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!onDelete) return;
    try {
      setSaving(true);
      setError(null);
      await onDelete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete the style.");
    } finally {
      setSaving(false);
    }
  }

  function setNumber(field: keyof StyleDefinition, value: string) {
    setDefinition((current) => ({ ...current, [field]: Number(value) }));
  }

  function setBasedOn(basedOn: string | null) {
    setDefinition((current) => {
      if (basedOn && !current.basedOn) return clearStyleValues({ ...current, basedOn });
      if (!basedOn && current.basedOn) return fillRootValues({ ...current, basedOn: null });
      return { ...current, basedOn };
    });
  }

  function toggleInheritance(field: keyof StyleDefinition, defaultValue: unknown) {
    setDefinition((current) => ({
      ...current,
      [field]: current[field] === null ? defaultValue : null,
    }));
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section aria-labelledby="style-editor-title" aria-modal="true" className="style-editor" role="dialog">
        <header className="style-editor-header">
          <div>
            <p className="eyebrow">Stylesheet</p>
            <h2 id="style-editor-title">{style ? `Edit ${style.name}` : "Add style"}</h2>
          </div>
          <button aria-label="Close style editor" className="modal-close" onClick={onClose} type="button">×</button>
        </header>

        <form onSubmit={submit}>
          <div className="style-editor-body">
            {error && <div className="error-message editor-error" role="alert">{error}</div>}
            <div className="field-grid two-columns">
              <label>
                <span>Name</span>
                <input
                  autoFocus
                  maxLength={120}
                  onChange={(event) => {
                    const name = event.target.value;
                    setDefinition((current) => ({
                      ...current,
                      name,
                      nextStyle: current.nextStyle === current.name ? name : current.nextStyle,
                    }));
                  }}
                  required
                  value={definition.name}
                />
              </label>
              <label>
                <span>Type</span>
                <select
                  disabled={Boolean(style)}
                  onChange={(event) =>
                    setDefinition(createDefaultStyle(event.target.value as StyleDefinition["type"]))
                  }
                  value={definition.type}
                >
                  <option value="paragraph">Paragraph</option>
                  <option value="character">Character</option>
                </select>
              </label>
            </div>

            <div className="field-grid two-columns">
              <label>
                <span>Based on</span>
                <select
                  onChange={(event) => setBasedOn(event.target.value || null)}
                  value={definition.basedOn ?? ""}
                >
                  <option value="">None</option>
                  {compatibleStyles.map((candidate) => (
                    <option key={candidate.id} value={candidate.name}>{candidate.name}</option>
                  ))}
                </select>
              </label>
              <OverrideField
                canInherit={Boolean(definition.basedOn)}
                inherited={definition.fontFamily === null}
                label="Font family"
                onToggle={() => toggleInheritance("fontFamily", "sans-serif")}
                parentName={definition.basedOn}
              >
                <select
                  onChange={(event) =>
                    setDefinition((current) => ({
                      ...current,
                      fontFamily: event.target.value as StyleDefinition["fontFamily"],
                    }))
                  }
                  value={definition.fontFamily ?? ""}
                >
                  <option value="serif">Serif</option>
                  <option value="sans-serif">Sans-serif</option>
                  <option value="typewriter">Typewriter</option>
                </select>
              </OverrideField>
              <OverrideField
                canInherit={Boolean(definition.basedOn)}
                inherited={definition.fontSize === null}
                label="Font size"
                onToggle={() => toggleInheritance("fontSize", 11)}
                parentName={definition.basedOn}
              >
                <input min="1" onChange={(event) => setNumber("fontSize", event.target.value)} type="number" value={definition.fontSize ?? ""} />
              </OverrideField>
              <div className="inline-property-fields">
                <OverrideField
                  canInherit={Boolean(definition.basedOn)}
                  inherited={definition.bold === null}
                  label="Bold"
                  onToggle={() => toggleInheritance("bold", false)}
                  parentName={definition.basedOn}
                >
                  <label className="checkbox-field property-checkbox">
                    <input
                      checked={definition.bold ?? false}
                      onChange={(event) =>
                        setDefinition((current) => ({ ...current, bold: event.target.checked }))
                      }
                      type="checkbox"
                    />
                    <span>Enabled</span>
                  </label>
                </OverrideField>
                <OverrideField
                  canInherit={Boolean(definition.basedOn)}
                  inherited={definition.underline === null}
                  label="Underline"
                  onToggle={() => toggleInheritance("underline", false)}
                  parentName={definition.basedOn}
                >
                  <label className="checkbox-field property-checkbox">
                    <input
                      checked={definition.underline ?? false}
                      onChange={(event) =>
                        setDefinition((current) => ({ ...current, underline: event.target.checked }))
                      }
                      type="checkbox"
                    />
                    <span>Enabled</span>
                  </label>
                </OverrideField>
              </div>
            </div>

            {definition.type === "paragraph" && (
              <>
                <h3 className="field-section-title">Paragraph settings</h3>
                <div className="field-grid three-columns">
                  <OverrideField
                    canInherit={Boolean(definition.basedOn)}
                    inherited={definition.nextStyle === null}
                    label="Next style"
                    onToggle={() => toggleInheritance("nextStyle", definition.name)}
                    parentName={definition.basedOn}
                  >
                    <select
                      onChange={(event) =>
                        setDefinition((current) => ({ ...current, nextStyle: event.target.value }))
                      }
                      value={definition.nextStyle ?? ""}
                    >
                      <option value={definition.name}>{definition.name} (itself)</option>
                      {paragraphStyles
                        .filter((candidate) => candidate.id !== style?.id && candidate.name !== definition.name)
                        .map((candidate) => (
                          <option key={candidate.id} value={candidate.name}>{candidate.name}</option>
                        ))}
                    </select>
                  </OverrideField>
                  <OverrideField
                    canInherit={Boolean(definition.basedOn)}
                    inherited={definition.justification === null}
                    label="Justification"
                    onToggle={() => toggleInheritance("justification", "left")}
                    parentName={definition.basedOn}
                  >
                    <select
                      onChange={(event) =>
                        setDefinition((current) => ({
                          ...current,
                          justification: event.target.value as StyleDefinition["justification"],
                        }))
                      }
                      value={definition.justification ?? ""}
                    >
                      <option value="left">Left</option>
                      <option value="center">Center</option>
                      <option value="right">Right</option>
                    </select>
                  </OverrideField>
                  {(["leftIndent", "rightIndent", "firstLineIndent", "spaceBefore", "spaceAfter"] as const).map((field) => (
                    <OverrideField
                      canInherit={Boolean(definition.basedOn)}
                      inherited={definition[field] === null}
                      key={field}
                      label={fieldLabels[field]}
                      onToggle={() => toggleInheritance(field, 0)}
                      parentName={definition.basedOn}
                    >
                      <input onChange={(event) => setNumber(field, event.target.value)} step="1" type="number" value={definition[field] ?? ""} />
                    </OverrideField>
                  ))}
                </div>
                <div className="inline-checkboxes">
                  {(["bullet", "numbering", "toc"] as const).map((field) => (
                    <OverrideField
                      canInherit={Boolean(definition.basedOn)}
                      inherited={definition[field] === null}
                      key={field}
                      label={{ bullet: "Bullet", numbering: "Numbering", toc: "Table of contents" }[field]}
                      onToggle={() => toggleInheritance(field, false)}
                      parentName={definition.basedOn}
                    >
                      <label className="checkbox-field property-checkbox">
                        <input
                          checked={definition[field] ?? false}
                          onChange={(event) =>
                            setDefinition((current) => ({ ...current, [field]: event.target.checked }))
                          }
                          type="checkbox"
                        />
                        <span>Enabled</span>
                      </label>
                    </OverrideField>
                  ))}
                </div>
              </>
            )}
          </div>

          <footer className="style-editor-footer">
            <div>
              {onDelete && <button className="delete-style-button" disabled={saving} onClick={() => void remove()} type="button">Delete style</button>}
            </div>
            <div>
              <button className="secondary-button" disabled={saving} onClick={onClose} type="button">Cancel</button>
              <button className="primary-button" disabled={saving || !definition.name.trim()} type="submit">
                {saving ? "Saving…" : "Save style"}
              </button>
            </div>
          </footer>
        </form>
      </section>
    </div>
  );
}

function OverrideField({
  label,
  inherited,
  canInherit,
  parentName,
  onToggle,
  children,
}: {
  label: string;
  inherited: boolean;
  canInherit: boolean;
  parentName: string | null;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="property-field">
      <div className="property-label">
        <span>{label}</span>
        {canInherit && (
          <button className="inherit-button" onClick={onToggle} type="button">
            {inherited ? "Set override" : "Inherit"}
          </button>
        )}
      </div>
      {inherited ? (
        <div className="inherited-value">Inherited from {parentName}</div>
      ) : (
        children
      )}
    </div>
  );
}

function clearStyleValues(definition: StyleDefinition): StyleDefinition {
  const common = {
    ...definition,
    fontFamily: null,
    fontSize: null,
    bold: null,
    underline: null,
  };
  return definition.type === "character"
    ? common
    : {
        ...common,
        nextStyle: null,
        justification: null,
        leftIndent: null,
        rightIndent: null,
        firstLineIndent: null,
        bullet: null,
        numbering: null,
        toc: null,
        spaceBefore: null,
        spaceAfter: null,
      };
}

function fillRootValues(definition: StyleDefinition): StyleDefinition {
  const common = {
    ...definition,
    fontFamily: definition.fontFamily ?? "sans-serif",
    fontSize: definition.fontSize ?? 11,
    bold: definition.bold ?? false,
    underline: definition.underline ?? false,
  };
  return definition.type === "character"
    ? common
    : {
        ...common,
        nextStyle: definition.nextStyle ?? definition.name,
        justification: definition.justification ?? "left",
        leftIndent: definition.leftIndent ?? 0,
        rightIndent: definition.rightIndent ?? 0,
        firstLineIndent: definition.firstLineIndent ?? 0,
        bullet: definition.bullet ?? false,
        numbering: definition.numbering ?? false,
        toc: definition.toc ?? false,
        spaceBefore: definition.spaceBefore ?? 0,
        spaceAfter: definition.spaceAfter ?? 0,
      };
}

function createDefaultStyle(type: StyleDefinition["type"]): StyleDefinition {
  const common = {
    name: type === "paragraph" ? "New paragraph style" : "New character style",
    type,
    basedOn: null,
    fontFamily: "sans-serif",
    fontSize: 11,
    bold: false,
    underline: false,
  } as const;
  return type === "character"
    ? common
    : {
        ...common,
        nextStyle: common.name,
        justification: "left",
        leftIndent: 0,
        rightIndent: 0,
        firstLineIndent: 0,
        bullet: false,
        numbering: false,
        toc: false,
        spaceBefore: 0,
        spaceAfter: 0,
      };
}

export function createStyleBasedOn(style: Pick<StyleOption, "name" | "type">): StyleDefinition {
  return clearStyleValues({
    ...createDefaultStyle(style.type),
    basedOn: style.name,
  });
}

const fieldLabels = {
  leftIndent: "Left indent",
  rightIndent: "Right indent",
  firstLineIndent: "First-line indent",
  spaceBefore: "Space before",
  spaceAfter: "Space after",
};
