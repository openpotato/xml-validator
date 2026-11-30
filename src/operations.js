/*------------------------------------------------------------
 * Copyright (c) STÜBER SYSTEMS GmbH. All rights reserved.
 * Licensed under the GNU Affero General Public License v3.0.
 *------------------------------------------------------------*/

/**
 * Represents a running asynchronous processing operation.
 *
 * The operation exposes a promise for its eventual result and
 * a cancellation function for interrupting the underlying work.
 *
 * @template T
 * @typedef {Object} OperationHandle
 * @property {Promise<T>} promise - Promise resolving to the operation result.
 * @property {() => void} cancel - Requests cancellation of the operation.
 */

/**
 * Starts a cancellable background processing operation.
 *
 * Each operation owns a dedicated Web Worker that is terminated
 * automatically when the operation completes, fails or is cancelled.
 * This isolates individual requests and prevents obsolete worker
 * messages from affecting subsequent operations.
 *
 * Progress messages are forwarded to the caller. Measurable progress
 * is represented as a percentage, while null indicates an
 * indeterminate processing stage.
 *
 * Cancellation initially requests cooperative termination, allowing
 * the processing worker to abort active file readers and terminate
 * its owned validation engine. If the worker cannot respond within
 * a short grace period, it is terminated directly.
 *
 * @template T
 * @param {object} request - Processing command and associated input data.
 * @param {(message: string, progress: number | null) => void} onProgress
 *   - Callback receiving processing status and optional progress percentage.
 * @returns {OperationHandle<T>} Handle for observing and cancelling
 *   the operation.
 */
export function startOperation(request, onProgress) {
  // Create a dedicated module worker for each operation. The relative
  // URL allows Vite to discover and bundle the worker as a separate asset.
  const worker = new Worker(
    new URL('./processing.worker.js', import.meta.url),
    { type: 'module' }
  );

  /**
   * Timer enforcing the cancellation grace period.
   *
   * @type {number | undefined}
   */
  let cancellationTimer;

  // Distinguish cancellation requests from completed operations
  // to make cancellation idempotent and suppress obsolete messages.
  let cancelled = false;
  let settled = false;

  /**
   * Rejects the operation promise from outside its executor.
   *
   * Required when cancellation must be enforced independently
   * of the worker's ability to respond.
   *
   * @type {(reason: Error) => void}
   */
  let rejectOperation = () => {};

  /** @type {Promise<T>} */
  const promise = new Promise((resolve, reject) => {
    rejectOperation = reject;

    // Translate worker protocol messages into progress callbacks
    // or settlement of the operation promise.
    worker.onmessage = ({ data }) => {
      if (cancelled) {
        // Once cancellation has been requested, ignore all messages
        // except the worker's cancellation acknowledgment.
        if (data.type === 'cancelled') {
          reject(
            new DOMException('Operation cancelled.', 'AbortError')
          );
        }

        return;
      }

      if (data.type === 'progress') {
        // Progress messages do not settle the operation promise.
        onProgress(data.message, data.progress);
      } else if (data.type === 'result') {
        resolve(data.result);
      } else if (data.type === 'error') {
        reject(new Error(data.message));
      }
    };

    // Handle unexpected worker execution failures separately
    // from application-level errors reported through messages.
    worker.onerror = event => {
      reject(
        cancelled
          ? new DOMException('Operation cancelled.', 'AbortError')
          : new Error(event.message || 'Processing worker failed.')
      );
    };

    // Handle failures while deserializing messages received from
    // the worker through the structured clone mechanism.
    worker.onmessageerror = () => {
      reject(
        cancelled
          ? new DOMException('Operation cancelled.', 'AbortError')
          : new Error('Unable to receive processing worker result.')
      );
    };

    // Start processing only after all message and error handlers
    // have been registered.
    worker.postMessage(request);
  }).finally(() => {
    // Always release worker resources, regardless of whether the
    // operation succeeded, failed or was cancelled.
    settled = true;

    clearTimeout(cancellationTimer);
    worker.terminate();
  });

  return {
    promise,

    /**
     * Requests cancellation of the active processing operation.
     *
     * Cancellation is idempotent. Repeated calls and calls made
     * after the operation has settled have no effect.
     *
     * The worker is first given an opportunity to release its own
     * resources. If it does not respond within 150 milliseconds,
     * the operation promise is rejected, triggering worker termination
     * through the shared cleanup handler.
     *
     * Cancelled operations reject with a DOMException whose name
     * is AbortError, allowing callers to distinguish intentional
     * cancellation from unexpected processing failures.
     *
     * @returns {void}
     */
    cancel() {
      if (settled || cancelled) return;

      cancelled = true;

      // Allow cooperative cancellation so the processing worker
      // can abort file reading and terminate its owned engine worker.
      //
      // Synchronous work, such as character decoding, may temporarily
      // prevent the worker from receiving cancellation messages.
      // Enforce cancellation after a short grace period in that case.
      cancellationTimer = window.setTimeout(
        () => rejectOperation(
          new DOMException('Operation cancelled.', 'AbortError')
        ),
        150
      );

      try {
        worker.postMessage({ type: 'cancel' });
      } catch {
        // If the worker cannot receive the cancellation request,
        // reject immediately and let the shared cleanup handler
        // release the remaining resources.
        rejectOperation(
          new DOMException('Operation cancelled.', 'AbortError')
        );
      }
    }
  };
}
