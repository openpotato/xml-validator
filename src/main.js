/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

import { SAMPLE_XML, SAMPLE_XSD } from './examples.js';
import { textOffset } from './helpers.js';
import { normalizeSchemaName } from './files.js';
import { startOperation } from './operations.js';
import { formatPreview, formatSize, PREVIEW_LENGTH, PREVIEW_THRESHOLD } from './preview.js';

/** @typedef {import('./validator.js').Diagnostic} Diagnostic */
/** @typedef {import('./validator.js').ValidationRequest} ValidationRequest */
/**
 * Validation outcome returned by the processing worker.
 *
 * @typedef {Object} ValidationReport
 * @property {string} label - Short status label.
 * @property {string} state - CSS status classification.
 * @property {string} message - Human-readable summary.
 * @property {Diagnostic[]} items - Associated validation diagnostics.
 */

/**
 * Returns the DOM element with the specified ID.
 *
 * @param {string} id - Element ID.
 * @returns {HTMLElement} The matching element.
 * @throws {Error} If the required element is missing.
 */
const $ = id => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing application element: ${id}`);
  return element;
};

// Cache required application controls and result elements at startup.
const xmlEditor = /** @type {HTMLTextAreaElement} */ ($('xml'));
const xsdEditor = /** @type {HTMLTextAreaElement} */ ($('xsd'));
const useXsd = /** @type {HTMLInputElement} */ ($('use-xsd'));
const validateButton = /** @type {HTMLButtonElement} */ ($('validate'));
const status = $('status');
const summary = $('summary');
const diagnostics = $('diagnostics');
const supplementary = $('supplementary');

// Track the original filenames independently of the editable document contents.
let xmlFileName = 'example.xml';
let schemaFileName = 'example.xsd';

// Remember the original file encoding separately from editable declarations.
let xmlEncoding = 'utf-8';
/** @type {Map<string, string>} */
let schemaEncodings = new Map([['example.xsd', 'utf-8']]);

/**
 * Supplementary schemas indexed by their local filenames.
 *
 * @type {Map<string, string>}
 */
let additionalSchemas = new Map();

/**
 * Complete XML source while the editor displays a read-only preview.
 * Null indicates that the textarea contains the authoritative source.
 * @type {string | null}
 */
let largeXml = null;

/**
 * Complete main schema source while a read-only preview is displayed.
 * Null indicates that the textarea contains the authoritative source.
 * @type {string | null}
 */
let largeXsd = null;

// Original byte sizes for metadata. Zero suppresses the size after editing.
let xmlSize = 0;
let xsdSize = 0;

// Monotonic revision used to discard validation results for obsolete inputs.
let contentRevision = 0;

/**
 * Active operation handle, or null when no background work is running.
 * @type {{cancel: () => void} | null}
 */
let pending = null;

// Cache the shared progress and cancellation controls.
const progressBar = /** @type {HTMLProgressElement} */ ($('operation-progress'));
const progressPanel = $('operation');
const progressText = $('operation-message');
const cancelButton = /** @type {HTMLButtonElement} */ ($('cancel-operation'));

/**
 * Updates the shared operation status and progress indicator.
 *
 * Numeric values represent measured completion percentages. Removing the
 * value attribute switches the native progress element to indeterminate mode.
 *
 * @param {string} message - Human-readable processing status.
 * @param {number | null} progress - Percentage from 0 to 100, or null when unknown.
 */
function showProgress(message, progress) {
  progressText.textContent = message;
  if (progress === null) progressBar.removeAttribute('value');
  else progressBar.value = progress;
}

/**
 * Synchronizes control availability with the active operation state.
 *
 * While processing, prevent changes to the document and schema collection
 * without disabling scrolling or the dedicated cancellation control.
 * Restore editor access afterward, preserving read-only large-file previews.
 *
 * @param {boolean} busy - Whether an operation is in progress.
 */
function setBusy(busy) {
  // Keep the shared progress panel visible only during active work.
  progressPanel.hidden = !busy;
  cancelButton.disabled = !busy;
  for (const editor of [xmlEditor, xsdEditor]) editor.setAttribute('aria-busy', String(busy));
  for (const id of ['validate', 'open-xml', 'open-xsd', 'add-xsd', 'example', 'clear', 'use-xsd', 'edit-xml', 'edit-xsd']) {
    /** @type {HTMLButtonElement | HTMLInputElement} */ ($(id)).disabled = busy;
  }
  for (const button of supplementary.querySelectorAll('button')) button.disabled = busy;
  // Read-only previews must remain protected even after processing ends.
  xmlEditor.readOnly = busy || largeXml !== null;
  xsdEditor.readOnly = busy || largeXsd !== null;
}

/**
 * Runs a background operation using the shared progress interface.
 *
 * Exposes the operation handle to the cancellation button and restores
 * the interface when the operation completes, fails or is cancelled.
 * Callers are responsible for handling errors and committing results.
 *
 * @template T
 * @param {object} request - Worker command and associated input data.
 * @param {string} message - Initial processing status.
 * @returns {Promise<T>} Result returned by the processing worker.
 */
async function process(request, message) {
  showProgress(message, null);
  setBusy(true);
  /** @type {{promise: Promise<T>, cancel: () => void} | undefined} */
  let operation;
  try {
    // Retain the handle so cancellation reaches the underlying worker.
    operation = startOperation(request, showProgress);
    pending = operation;
    return await operation.promise;
  } finally {
    // Restore the controls on every exit path, including cancellation.
    pending = null;
    setBusy(false);
  }
}

/**
 * Recognizes intentional cancellation and reports it to the user.
 *
 * @param {unknown} error - Rejection received from a processing operation.
 * @returns {boolean} Whether the error represents cancellation.
 */
function isCancelled(error) {
  if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') {
    report('Cancelled', '', 'Operation cancelled. The previous document contents were retained.');
    return true;
  }
  return false;
}

/**
 * Presents a complete editable document or a bounded read-only preview.
 *
 * In preview mode, retain the complete source separately so display-only
 * omission notices and diagnostic excerpts never enter the validation input.
 * Synchronize the editor and its associated preview controls together.
 *
 * @param {'xml' | 'xsd'} kind - Document editor to update.
 * @param {string} text - Complete decoded source text.
 * @param {boolean} large - Whether to activate read-only preview mode.
 * @param {string} [preview] - Optional precomputed initial preview.
 */
function present(kind, text, large, preview = text.slice(0, PREVIEW_LENGTH)) {
  const editor = kind === 'xml' ? xmlEditor : xsdEditor;
  // Store full source only when the textarea is not authoritative.
  if (kind === 'xml') largeXml = large ? text : null;
  else largeXsd = large ? text : null;
  editor.value = large ? formatPreview(preview, preview.length < text.length) : text;
  $('preview-' + kind).textContent = 'Read-only preview (first 32,768 characters at most). The complete file is validated.';
  editor.readOnly = large;
  $('edit-' + kind).hidden = !large;
  $('preview-' + kind).hidden = !large;
}

/**
 * Switches a large document from preview mode to full editor mode.
 *
 * Rendering the complete source is explicitly requested by the user because
 * large textarea updates can temporarily block the main browser thread.
 *
 * @param {'xml' | 'xsd'} kind - Document editor to switch.
 */
function editFullDocument(kind) {
  if (pending) return;
  const text = kind === 'xml' ? largeXml : largeXsd;
  if (text === null) return;
  // Rendering a huge editable textarea can block the browser; this is opt-in.
  present(kind, text, false);
}

/**
 * Updates the visible validation status using plain text.
 *
 * @param {string} label - Status label.
 * @param {string} [state=''] - Optional CSS state class.
 */
function setStatus(label, state = '') {
  status.textContent = label;
  status.className = `status ${state}`.trim();
}

/**
 * Removes all previously rendered validation diagnostics.
 */
function clearDiagnostics() {
  diagnostics.replaceChildren();
}

/**
 * Renders validation diagnostics and enables navigation to available
 * editor locations.
 *
 * @param {Diagnostic[]} items - Diagnostics to display.
 */
function showDiagnostics(items) {
  clearDiagnostics();

  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'diagnostic';

    const heading = document.createElement('div');
    heading.className = 'diagnostic-head';

    const severity = document.createElement('span');
    severity.className = `diagnostic-kind ${item.severity === 'warning' ? 'warning' : ''}`.trim();
    severity.textContent = item.severity === 'warning' ? 'Warning' : 'Error';

    heading.append(severity);

    // Only diagnostics with a known editor location can move the caret.
    const position = document.createElement('button');
    position.type = 'button';
    position.className = 'diagnostic-location';

    const label = item.file || (item.target === 'xsd' ? schemaFileName : xmlFileName);

    position.textContent = (item.line ?? 0) > 0
      ? `${label}:${item.line}${(item.column ?? 0) > 0 ? `:${item.column}` : ''}`
      : label;

    const target = item.target === 'xsd' ? xsdEditor : xmlEditor;

    if ((item.line ?? 0) > 0 && item.target !== 'external') {
      position.addEventListener('click', async () => {
        if (pending) return;
        const source = item.target === 'xsd' ? largeXsd : largeXml;
        // A preview cannot be navigated using offsets into the complete source.
        // Request a bounded excerpt from the worker instead.
        if (source !== null) {
          try {
            /** @type {{text: string, firstLine: number, truncated: boolean}} */
            const excerpt = await process({ type: 'excerpt', text: source, line: item.line }, 'Finding source excerpt…');
            target.value = formatPreview(excerpt.text, excerpt.truncated);
            $('preview-' + item.target).textContent = `Read-only excerpt from line ${excerpt.firstLine}. The complete file is validated.`;
            target.focus();
          } catch (error) { if (!isCancelled(error)) showLoadError(String(error)); }
          return;
        }
        // For editable documents, navigate directly to the diagnostic position.
        const offset = textOffset(target.value, item.line ?? 0, item.column ?? 0);
        target.focus();
        target.setSelectionRange(offset, offset);
      });
    } else {
      position.disabled = true;
    }

    heading.append(position);

    const p = document.createElement('p');
    p.className = 'diagnostic-message';

    // Treat validator messages as text, never as executable HTML.
    p.textContent = item.message;

    li.append(heading, p);
    diagnostics.append(li);
  }
}

/**
 * Updates the status, summary and diagnostic list together.
 *
 * @param {string} label - Status label.
 * @param {string} state - CSS state class.
 * @param {string} message - Human-readable result summary.
 * @param {Diagnostic[]} [items=[]] - Associated diagnostics.
 */
function report(label, state, message, items = []) {
  setStatus(label, state);
  summary.textContent = message;
  showDiagnostics(items);
}

/**
 * Invalidates the previous validation result after an input change.
 *
 * If validation is currently running, the revision is incremented so
 * that the pending result can be discarded when it becomes available.
 */
function markChanged() {
  contentRevision++;

  if (!pending) {
    report(
      'Not checked',
      '',
      'Content has changed. Select Validate to check the current document.'
    );
  }
}

/**
 * Renders the supplementary schema list with individual removal controls.
 *
 * Removing a schema also invalidates the previous validation result,
 * because the available schema dependencies have changed.
 */
function showAdditionalSchemas() {
  supplementary.replaceChildren();

  for (const name of additionalSchemas.keys()) {
    const chip = document.createElement('span');
    chip.className = 'file-chip';

    const text = document.createElement('span');
    text.textContent = `${name} · ${schemaEncodings.get(name) || 'unknown'}`;

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${name}`);
    remove.title = `Remove ${name}`;
    remove.textContent = '×';

    remove.addEventListener('click', () => {
      additionalSchemas.delete(name);
      schemaEncodings.delete(name);
      showAdditionalSchemas();
      markChanged();
    });

    chip.append(text, remove);
    supplementary.append(chip);
  }
}

/**
 * Synchronizes filename, original encoding and available byte-size metadata.
 *
 * Missing metadata is omitted rather than replaced with an estimated value.
 */
function updateNames() {
  $('xml-filename').textContent = [xmlFileName, xmlEncoding, xmlSize ? formatSize(xmlSize) : ''].filter(Boolean).join(' · ');
  const encoding = schemaEncodings.get(schemaFileName);
  $('xsd-filename').textContent = [schemaFileName, encoding, xsdSize ? formatSize(xsdSize) : ''].filter(Boolean).join(' · ');
}

/**
 * Loads the built-in XML and XSD examples, enables schema validation
 * and resets the supplementary schema collection.
 */
function loadExample() {
  present('xml', SAMPLE_XML, false);
  present('xsd', SAMPLE_XSD, false);
  xmlSize = new Blob([SAMPLE_XML]).size;
  xsdSize = new Blob([SAMPLE_XSD]).size;

  xmlFileName = 'example.xml';
  schemaFileName = 'example.xsd';
  xmlEncoding = 'utf-8';
  schemaEncodings = new Map([[schemaFileName, 'utf-8']]);

  additionalSchemas.clear();
  useXsd.checked = true;

  updateNames();
  showAdditionalSchemas();
  contentRevision++;

  report(
    'Ready',
    '',
    'Example loaded. Select Validate to check the XML against the XSD.'
  );
}

/**
 * Clears both editors and restores the initial document settings.
 */
function clearAll() {
  present('xml', '', false);
  present('xsd', '', false);
  xmlSize = xsdSize = 0;

  xmlFileName = 'document.xml';
  schemaFileName = 'schema.xsd';
  xmlEncoding = '';
  schemaEncodings.clear();

  additionalSchemas.clear();
  useXsd.checked = true;

  updateNames();
  showAdditionalSchemas();
  contentRevision++;

  report(
    'Ready',
    '',
    'Paste or open XML and an optional XSD schema to begin.'
  );
}

/**
 * Displays a file-loading failure in the shared diagnostic area.
 *
 * @param {string} message - Details of the failure.
 */
function showLoadError(message) {
  report(
    'File error',
    'error',
    'Unable to open the selected file.',
    [
      {
        severity: 'error',
        target: 'external',
        file: 'Local file',
        message
      }
    ]
  );
}

/**
 * Loads the first selected or dropped file into the XML editor.
 *
 * @param {FileList | null} files - Selected or dropped files.
 * @returns {Promise<void>} Completes after loading or reporting an error.
 */
async function openXmlFiles(files) {
  if (pending || !files?.length) return;

  try {
    const file = files[0];

    /** @type {import('./encoding.js').DecodedXml & {large: boolean, preview: string}} */
    const decoded = await process({ type: 'openXml', file }, `Opening ${file.name}…`);
    // Commit the new document only after successful reading and decoding.
    present('xml', decoded.text, decoded.large, decoded.preview);
    xmlSize = file.size;
    xmlEncoding = decoded.encoding;
    xmlFileName = normalizeSchemaName(file.name) || 'document.xml';

    updateNames();
    markChanged();
  } catch (error) {
    if (!isCancelled(error)) showLoadError(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Loads XSD files as a new main schema set or merges them into the
 * existing supplementary schema collection.
 *
 * All selected files are checked before the current schema collection
 * is modified.
 *
 * @param {FileList | null} files - Selected or dropped schema files.
 * @param {boolean} useFirstAsMain - Whether the first file replaces
 *   the main schema.
 * @returns {Promise<void>} Completes after loading or reporting an error.
 */
async function openXsdFiles(files, useFirstAsMain) {
  if (pending || !files?.length) return;

  try {
    /** @type {Awaited<ReturnType<import('./files.js').readSchemaFiles>>} */
    const next = await process({ type: 'openXsd', files: Array.from(files), replace: useFirstAsMain, mainName: schemaFileName, mainContent: largeXsd ?? xsdEditor.value, additional: additionalSchemas }, 'Opening schema files…');
    // Commit the new schema collection only after all selected files are loaded.
    if (useFirstAsMain) {
      schemaFileName = next.mainName;
      xsdSize = files[0].size;
      present('xsd', next.mainContent, xsdSize > PREVIEW_THRESHOLD || next.mainContent.length > PREVIEW_THRESHOLD);
    }
    additionalSchemas = next.additional;
    schemaEncodings = useFirstAsMain ? next.encodings : new Map([...schemaEncodings, ...next.encodings]);

    updateNames();
    showAdditionalSchemas();
    markChanged();
  } catch (error) {
    if (!isCancelled(error)) showLoadError(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Connects a visible button to a file input and its loading callback.
 *
 * @param {string} buttonId - ID of the visible button.
 * @param {string} fileId - ID of the file input.
 * @param {function(FileList | null): Promise<void>} callback - File-loading handler.
 */
function bindFilePicker(buttonId, fileId, callback) {
  const input = /** @type {HTMLInputElement} */ ($(fileId));

  $(buttonId).addEventListener('click', () => input.click());

  input.addEventListener('change', async () => {
    const files = input.files;

    await callback(files);

    // Reset the input so the same file can be selected again.
    input.value = '';
  });
}

/**
 * Enables local file drops on an editor and manages visual drag feedback.
 *
 * Non-file drag operations retain their native browser behavior.
 *
 * @param {HTMLElement} target - Drop target element.
 * @param {function(FileList): Promise<void>} callback - File-loading handler.
 */
function bindDropTarget(target, callback) {
  target.addEventListener('dragover', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;

    event.preventDefault();

    // Indicate that the file is read locally rather than moved.
    event.dataTransfer.dropEffect = 'copy';

    target.classList.add('drag-over');
  });

  target.addEventListener('dragleave', () => {
    target.classList.remove('drag-over');
  });

  target.addEventListener('drop', event => {
    target.classList.remove('drag-over');

    if (!event.dataTransfer?.files.length) return;

    // Prevent the browser from opening the dropped file directly.
    event.preventDefault();

    void callback(event.dataTransfer.files);
  });
}

/**
 * Validates a stable snapshot of the current XML and schema collection.
 *
 * Always use the complete source rather than the visible preview. Parsing
 * and schema compilation are delegated to the background processing worker.
 * A revision check prevents obsolete results from replacing newer UI state.
 *
 * @returns {Promise<void>} Completes after reporting validation or an error.
 */
async function validateXml() {
  if (pending) return;
  // Snapshot full source and schema dependencies before dispatching the worker.
  /** @type {ValidationRequest} */
  const request = {
    xml: largeXml ?? xmlEditor.value,
    xmlName: xmlFileName,
    schema: largeXsd ?? xsdEditor.value,
    schemaName: schemaFileName,
    additional: new Map(additionalSchemas)
  };
  const revision = contentRevision;
  report('Working', '', 'Checking documents locally.');
  try {
    /** @type {ValidationReport} */
    const result = await process({ type: 'validate', request, useXsd: useXsd.checked, base: new URL(import.meta.env.BASE_URL, document.baseURI).href }, 'Checking XML syntax…');
    // Ignore results if the input changed after the snapshot was created.
    if (revision !== contentRevision) return;
    report(result.label, result.state, result.message, result.items);
  } catch (error) {
    if (!isCancelled(error)) report('Engine error', 'error', 'The local validator could not complete validation.', [{ severity: 'error', target: 'external', message: error instanceof Error ? error.message : String(error) }]);
  }
}

// Invalidate results whenever the document or validation options change.
xmlEditor.addEventListener('input', () => { xmlSize = 0; updateNames(); markChanged(); });
xsdEditor.addEventListener('input', () => { xsdSize = 0; updateNames(); markChanged(); });
useXsd.addEventListener('change', () => markChanged());

// Connect the primary application actions.
validateButton.addEventListener('click', validateXml);
$('example').addEventListener('click', loadExample);
$('clear').addEventListener('click', clearAll);
cancelButton.addEventListener('click', () => { if (pending) { cancelButton.disabled = true; showProgress('Cancelling…', null); pending.cancel(); } });
$('edit-xml').addEventListener('click', () => editFullDocument('xml'));
$('edit-xsd').addEventListener('click', () => editFullDocument('xsd'));

// Share the same loading handlers between file pickers and drag-and-drop.
bindFilePicker('open-xml', 'xml-file', openXmlFiles);
bindFilePicker('open-xsd', 'xsd-file', files => openXsdFiles(files, true));
bindFilePicker('add-xsd', 'extra-xsd-file', files => openXsdFiles(files, false));

bindDropTarget(xmlEditor, openXmlFiles);
bindDropTarget(xsdEditor, files => openXsdFiles(files, true));

// Ctrl+Enter (Windows/Linux) or Cmd+Enter (macOS) starts validation.
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    validateXml();
  }
});

// Start with a ready-to-validate example.
loadExample();
