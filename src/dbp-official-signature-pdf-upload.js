import {humanFileSize} from '@dbp-toolkit/common/i18next.js';
import {css, html} from 'lit';
import {DBPSelect, ScopedElementsMixin} from '@dbp-toolkit/common';
import DBPSignatureLitElement from './dbp-signature-lit-element';
import {PdfPreview} from './dbp-pdf-preview';
import * as commonUtils from '@dbp-toolkit/common/utils';
import * as utils from './utils';
import {Button, Icon, IconButton, LoadingButton, MiniSpinner, Modal} from '@dbp-toolkit/common';
import * as commonStyles from '@dbp-toolkit/common/styles';
import {TooltipElement} from '@dbp-toolkit/tooltip';
import {classMap} from 'lit/directives/class-map.js';
import {FileSource} from '@dbp-toolkit/file-handling';
import {FileSink} from '@dbp-toolkit/file-handling';
import {sendNotification} from '@dbp-toolkit/common/notification';
import {PdfAnnotationView} from './dbp-pdf-annotation-view';
import * as SignatureStyles from './styles';
import {CustomTabulatorTable} from './table-components.js';
import {EsignApi} from './api.js';

/** @typedef {import('./dbp-signature-lit-element').SignatureEntry} SignatureEntry */

class OfficialSignaturePdfUpload extends ScopedElementsMixin(DBPSignatureLitElement) {
    constructor() {
        super();
        this.entryPointUrl = '';
        this.nextcloudWebAppPasswordURL = '';
        this.nextcloudWebDavURL = '';
        this.nextcloudName = '';
        this.nextcloudFileURL = '';
        this.nextcloudAuthInfo = '';
        this.fileHandlingEnabledTargets = 'local';
        /** @type {SignatureEntry|null} */
        this.activeSigningEntry = null;

        // Bind all event handlers
        this._setQueuedFilesTabulatorTable = this.setQueuedFilesTabulatorTable.bind(this);
        this._tabulatorTableHandleCollapse = this.tabulatorTableHandleCollapse.bind(this);
        this._handleTableSelection = this.handleTableSelection.bind(this);
        this._handleModalClosed = this.handleModalClosed.bind(this);
        this._handlePdfModalClosing = this.handlePdfModalClosing.bind(this);
        this._handleAnnotationModalClosing = this.handleAnnotationModalClosing.bind(this);

        this._api = new EsignApi(this);
    }

    static get scopedElements() {
        return {
            'dbp-icon': Icon,
            'dbp-file-source': FileSource,
            'dbp-file-sink': FileSink,
            'dbp-pdf-preview': PdfPreview,
            'dbp-mini-spinner': MiniSpinner,
            'dbp-button': Button,
            'dbp-icon-button': IconButton,
            'dbp-loading-button': LoadingButton,
            'dbp-pdf-annotation-view': PdfAnnotationView,
            'dbp-esign-tabulator-table': CustomTabulatorTable,
            'dbp-tooltip': TooltipElement,
            'dbp-modal': Modal,
            'dbp-select': DBPSelect,
        };
    }

    static get properties() {
        return {
            ...super.properties,
        };
    }

    connectedCallback() {
        super.connectedCallback();

        // Add event listeners using bound methods
        window.addEventListener('dbp-pdf-preview-accept', this._setQueuedFilesTabulatorTable);
        window.addEventListener('dbp-pdf-annotations-save', this._setQueuedFilesTabulatorTable);
        window.addEventListener('dbp-pdf-annotations-cancel', this._setQueuedFilesTabulatorTable);
        window.addEventListener(
            'dbp-tabulator-table-collapsible-event',
            this._tabulatorTableHandleCollapse,
        );
        window.addEventListener(
            'dbp-tabulator-table-row-selection-changed-event',
            this._handleTableSelection,
        );
        window.addEventListener('dbp-modal-closed', this._handleModalClosed);
        window.addEventListener('dbp-pdf-preview-accept', this._handlePdfModalClosing);
        window.addEventListener('dbp-pdf-preview-cancel', this._handlePdfModalClosing);
        window.addEventListener('dbp-pdf-annotations-cancel', this._handleAnnotationModalClosing);
        window.addEventListener('dbp-pdf-annotations-save', this._handleAnnotationModalClosing);
    }

    disconnectedCallback() {
        // Remove event listeners using bound methods
        window.removeEventListener('dbp-pdf-preview-accept', this._setQueuedFilesTabulatorTable);
        window.removeEventListener('dbp-pdf-annotations-save', this._setQueuedFilesTabulatorTable);
        window.removeEventListener(
            'dbp-pdf-annotations-cancel',
            this._setQueuedFilesTabulatorTable,
        );
        window.removeEventListener(
            'dbp-tabulator-table-collapsible-event',
            this._tabulatorTableHandleCollapse,
        );
        window.removeEventListener(
            'dbp-tabulator-table-row-selection-changed-event',
            this._handleTableSelection,
        );
        window.removeEventListener('dbp-modal-closed', this._handleModalClosed);
        window.removeEventListener('dbp-pdf-preview-accept', this._handlePdfModalClosing);
        window.removeEventListener('dbp-pdf-preview-cancel', this._handlePdfModalClosing);
        window.removeEventListener(
            'dbp-pdf-annotations-cancel',
            this._handleAnnotationModalClosing,
        );
        window.removeEventListener('dbp-pdf-annotations-save', this._handleAnnotationModalClosing);

        super.disconnectedCallback();
    }

    firstUpdated(changedProperties) {
        super.firstUpdated(changedProperties);

        this.tableQueuedFilesTable = /** @type {CustomTabulatorTable} */ (
            this._('#table-queued-files')
        );
        this.tableSignedFilesTable = /** @type {CustomTabulatorTable} */ (
            this._('#table-signed-files')
        );
        this.tableFailedFilesTable = /** @type {CustomTabulatorTable} */ (
            this._('#table-failed-files')
        );
    }

    async queueFile(file) {
        let id = await super.queueFile(file);
        this.setQueuedFilesTabulatorTable();
        this.requestUpdate();
        return id;
    }

    /**
     * Starts or continues the signing process
     */
    async processSigningQueue() {
        const i18n = this._i18n;
        if (this.queuedFiles.size === 0) {
            this.signingProcessActive = false;
            return;
        }

        this.signingProcessActive = true;
        this.signaturePlacementInProgress = false;

        // Validate that all PDFs with a signature have manual placement
        let errorInPositioning = false;
        for (const key of this.queuedFiles.keys()) {
            if (errorInPositioning === true) continue;
            const entry = this.getQueuedFile(key);
            if (
                entry.needsPlacement &&
                entry.placementMode === 'auto' &&
                (this.selectedQueuedFiles.length === 0 || this.fileIsSelectedFile(key))
            ) {
                // Some have a signature but are not "manual", stop everything
                sendNotification({
                    summary: i18n.t('error-manual-positioning-missing-title'),
                    body: i18n.t('error-manual-positioning-missing'),
                    type: 'danger',
                    timeout: 0,
                });
                errorInPositioning = true;
            }
        }
        if (errorInPositioning) {
            this.signingProcessActive = false;
            await this.stopSigningProcess();
            return;
        }

        const hasSelection = this.selectedQueuedFiles.length > 0;

        while (this.signingProcessActive && this.queuedFiles.size > 0) {
            /** @type {string|null} */
            let key = null;
            if (this.selectedQueuedFiles.length > 0) {
                // If we have selected files in the table use the selected file
                while (this.selectedQueuedFiles.length > 0 && key === null) {
                    const selectedFile = this.selectedQueuedFiles.shift();
                    if (selectedFile && this.queuedFiles.has(selectedFile.key)) {
                        key = selectedFile.key;
                    }
                }
                this.selectedFilesProcessing = key !== null;
            } else if (hasSelection) {
                // All selected files have been processed, stop
                break;
            } else {
                // Process all queued files
                key = this.queuedFiles.keys().next().value ?? null;
            }

            if (key === null) {
                break;
            }

            const entry = this.takeFileFromQueue(key);
            if (!entry) {
                continue;
            }
            let file = entry.file;
            this.activeSigningEntry = entry;
            this.uploadInProgress = true;
            // prepare parameters to tell PDF-AS where and how the signature should be placed
            const position = utils.getSignaturePositionParams(
                entry.placementMode,
                entry.signaturePlacement,
            );
            const params = {...position, profile: this.selectedProfile};
            this.uploadStatusFileName = file.name;
            this.uploadStatusText = i18n.t('official-pdf-upload.upload-status-file-text', {
                fileName: file.name,
                fileSize: humanFileSize(file.size, false),
            });

            const annotations = entry.annotations;
            await this.signFile(file, params, annotations);
            this.uploadInProgress = false;
        }

        this.signingProcessActive = false;
        await this.stopSigningProcess();
    }

    /**
     * @param file
     * @param params
     * @param annotations
     * @returns {Promise<void>}
     */
    async signFile(file, params = {}, annotations = []) {
        /** @type {object|null} */
        let userText = null;
        // add annotations
        if (annotations.length > 0) {
            file = await this.addAnnotationsToFile(file, annotations);
            // Also send annotations to the server so they get included in the signature block
            userText = this.getUserTextForAnnotations(annotations);
        }

        let signedDocument;
        try {
            signedDocument = await this._api.createAdvancedlySignedDocument(file, params, userText);
        } catch (error) {
            if (error.message) {
                sendNotification({
                    summary: 'Error!',
                    body: error.message,
                    type: 'danger',
                    timeout: 0,
                });
                console.log(`Error message: ${error.message}`);
            }

            this.addToErrorFiles(this.activeSigningEntry, error.detail ?? error.message);
            this.activeSigningEntry = null;
            this.sendReportNotification();
            return;
        }

        const activeSigningEntry = this.activeSigningEntry;
        if (activeSigningEntry === null) {
            throw new Error('No active signing entry');
        }

        let filename = utils.generateSignedFileName(activeSigningEntry.file.name);
        const arr = utils.convertDataURIToBinary(signedDocument.contentUrl);
        let signedFile = new File([arr], filename, {
            type: utils.getDataURIContentType(signedDocument.contentUrl),
        });
        this.addSignedFile(activeSigningEntry.key, signedFile);
        this.signedFilesCountToReport++;

        this.sendSetPropertyEvent('analytics-event', {
            category: 'OfficialSigning',
            action: 'DocumentSigned',
            name: signedFile.size,
        });
        this.activeSigningEntry = null;
        this.sendReportNotification();
    }

    /**
     * Decides if the "beforeunload" event needs to be canceled
     *
     * @param event
     */
    onReceiveBeforeUnload(event) {
        const i18n = this._i18n;
        // we don't need to stop if there are no signed files
        if (this.signedFiles.size === 0) {
            return;
        }

        // we need to handle custom events ourselves
        if (!event.isTrusted) {
            // note that this only works with custom event since calls of "confirm" are ignored
            // in the non-custom event, see https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeunload_event
            const result = confirm(i18n.t('official-pdf-upload.confirm-page-leave'));

            // don't stop the page leave if the user wants to leave
            if (result) {
                return;
            }
        }

        // Cancel the event as stated by the standard
        event.preventDefault();

        // Chrome requires returnValue to be set
        event.returnValue = '';
    }

    addToErrorFiles(sigEntry, errorMessage) {
        const errorEntry = this.storeErrorFile(sigEntry, errorMessage);
        if (!errorEntry) {
            return;
        }

        this.errorFilesCountToReport++;

        this.sendSetPropertyEvent('analytics-event', {
            category: 'officiallySigning',
            action: 'SigningFailed',
            name: errorMessage,
        });
    }

    loginCallback(auth) {
        void this.fetchProfiles('advanced');
    }

    update(changedProperties) {
        super.update(changedProperties);

        changedProperties.forEach((oldValue, propName) => {
            switch (propName) {
                case 'lang':
                    this.setQueuedFilesTabulatorTable();
                    break;
                case 'queuedFiles':
                    this.setQueuedFilesTabulatorTable();
                    break;
                case 'signedFiles':
                    this.setSignedFilesTabulatorTable();
                    break;
                case 'errorFiles':
                    this.setFailedFilesTabulatorTable();
                    break;
            }
        });
    }

    clearQueuedFiles() {
        const filesToRemove =
            this.selectedQueuedFiles.length > 0
                ? this.selectedQueuedFiles.map((selectedFile) => selectedFile.key)
                : [...this.queuedFiles.keys()];
        super.clearQueuedFiles(filesToRemove);
    }

    static get styles() {
        // language=css
        return css`
            ${commonStyles.getThemeCSS()}
            ${commonStyles.getGeneralCSS(false)}
            ${commonStyles.getButtonCSS()}
            ${commonStyles.getNotificationCSS()}
            ${SignatureStyles.getSignatureCss()}

            .annotation-text {
                margin: 0;
            }

            .profile-select {
                display: flex;
                flex-direction: column;
                align-items: flex-start;
                gap: 0.5em;
                margin-bottom: 1em;
            }
        `;
    }

    async stopSigningProcess() {
        this.signingProcessActive = false;

        if (this.activeSigningEntry) {
            await this.reQueueFile(this.activeSigningEntry);
            this.activeSigningEntry = null;
        }
    }

    _onLoginClicked(e) {
        this.sendSetPropertyEvent('requested-login-status', 'logged-in');
        e.preventDefault();
    }

    cancelPDFPreview() {
        const preview = /** @type {PdfPreview|null} */ (this._('dbp-pdf-preview'));
        preview?.sendCancelEvent();
    }

    acceptPDFPreview() {
        const preview = /** @type {PdfPreview|null} */ (this._('dbp-pdf-preview'));
        preview?.sendAcceptEvent();
    }

    render() {
        const i18n = this._i18n;

        let profileOptions = this.getProfileOptions();

        return html`
            <div
                class="${classMap({
                    hidden:
                        !this.isLoggedIn() || !this.hasSignaturePermissions() || this.isLoading(),
                })}">
                <div class="field">
                    <div class="control">
                        <p class="description">${i18n.t('official-pdf-upload.upload-text')}</p>
                        ${
                            profileOptions.length > 1
                                ? html`
                                      <div class="profile-select">
                                          <label class="profile-select-label">
                                              ${i18n.t('official-pdf-upload.profile-select-label')}
                                          </label>
                                          <dbp-select
                                              id="profile-select-dropdown"
                                              label="${this.getProfileDisplayNameInLanguage(
                                                  this.selectedProfile,
                                              )}"
                                              value="${this.selectedProfile}"
                                              .options=${profileOptions}
                                              align="left"
                                              @change="${this.profileSelection}"></dbp-select>
                                      </div>
                                  `
                                : ''
                        }
                        <button
                            @click="${() => {
                                this._('#file-source').setAttribute('dialog-open', '');
                            }}"
                            ?disabled="${this.signingProcessActive || this.selectedProfile === ''}"
                            class="button is-primary"
                            id="upload-pdf-button">
                            <dbp-icon name="select-all" aria-hidden="true"></dbp-icon>
                            ${i18n.t('official-pdf-upload.upload-button-label')}
                        </button>
                        <dbp-file-source
                            id="file-source"
                            context="${i18n.t('official-pdf-upload.file-picker-context')}"
                            subscribe="nextcloud-store-session:nextcloud-store-session"
                            allowed-mime-types="application/pdf"
                            enabled-targets="${this.fileHandlingEnabledTargets}"
                            nextcloud-auth-url="${this.nextcloudWebAppPasswordURL}"
                            nextcloud-web-dav-url="${this.nextcloudWebDavURL}"
                            nextcloud-name="${this.nextcloudName}"
                            nextcloud-auth-info="${this.nextcloudAuthInfo}"
                            nextcloud-file-url="${this.nextcloudFileURL}"
                            decompress-zip
                            max-file-size="32000"
                            lang="${this.lang}"
                            ?disabled="${this.signingProcessActive}"
                            text="${i18n.t('official-pdf-upload.upload-area-text')}"
                            button-label="${i18n.t('official-pdf-upload.upload-button-label')}"
                            @dbp-file-source-file-selected="${this.onFileSelected}"
                            @dbp-file-source-switched="${
                                this.onFileSourceSwitch
                            }"></dbp-file-source>
                    </div>
                </div>
                <div id="grid-container">
                    <div class="table-container">
                        <div
                            class="files-block queued-files field ${classMap({
                                hidden: this.queuedFiles.size === 0,
                            })}">
                            <!-- Queued files headline and queueing spinner -->
                            <h3 class="section-title">
                                ${i18n.t('official-pdf-upload.queued-files-label')}
                            </h3>
                            <div class="control field tabulator-actions">
                                <div class="table-actions">
                                    <dbp-loading-button
                                        id="expand-all-btn-queued-files"
                                        class="${classMap({
                                            hidden: this._isExpandHidden(
                                                this.queuedFilesTableExpanded,
                                                this.queuedFilesTableCollapsible,
                                                this.queuedFiles.size,
                                            ),
                                        })}"
                                        value="${i18n.t('qualified-pdf-upload.expand-all')}"
                                        @click="${() => {
                                            this.tableQueuedFilesTable.expandAll();
                                            this.queuedFilesTableExpanded = true;
                                        }}"
                                        title="${i18n.t('qualified-pdf-upload.expand-all')}">
                                        <dbp-icon name="chevron-down" aria-hidden="true"></dbp-icon>
                                        ${i18n.t('qualified-pdf-upload.expand-all')}
                                    </dbp-loading-button>

                                    <dbp-loading-button
                                        id="collapse-all-btn-queued-files"
                                        class="${classMap({
                                            hidden: this._isCollapseHidden(
                                                this.queuedFilesTableExpanded,
                                                this.queuedFilesTableCollapsible,
                                                this.queuedFiles.size,
                                            ),
                                        })}"
                                        value="${i18n.t('qualified-pdf-upload.collapse-all')}"
                                        @click="${() => {
                                            this.tableQueuedFilesTable.collapseAll();
                                            this.queuedFilesTableExpanded = false;
                                        }}"
                                        title="${i18n.t('qualified-pdf-upload.collapse-all')}">
                                        <dbp-icon name="chevron-up" aria-hidden="true"></dbp-icon>
                                        ${i18n.t('qualified-pdf-upload.collapse-all')}
                                    </dbp-loading-button>

                                    <dbp-loading-button
                                        id="select-all-btn-queued-files"
                                        class="${classMap({
                                            hidden: this.queuedFilesTableAllSelected,
                                        })}"
                                        value="${i18n.t('qualified-pdf-upload.select-all')}"
                                        @click="${() => {
                                            this.queuedFilesTableAllSelected = true;
                                            this.tableQueuedFilesTable.selectAllRows();
                                        }}"
                                        title="${i18n.t('qualified-pdf-upload.select-all')}">
                                        <dbp-icon name="select-all" aria-hidden="true"></dbp-icon>
                                        ${i18n.t('qualified-pdf-upload.select-all')}
                                    </dbp-loading-button>

                                    <dbp-loading-button
                                        id="deselect-all-btn-queued-files"
                                        class="${classMap({
                                            hidden: !this.queuedFilesTableAllSelected,
                                        })}"
                                        value="${i18n.t('qualified-pdf-upload.deselect-all')}"
                                        @click="${() => {
                                            this.queuedFilesTableAllSelected = false;
                                            this.tableQueuedFilesTable.deselectAllRows();
                                        }}"
                                        title="${i18n.t('qualified-pdf-upload.deselect-all')}">
                                        <dbp-icon name="deselect-all" aria-hidden="true"></dbp-icon>
                                        ${i18n.t('qualified-pdf-upload.deselect-all')}
                                    </dbp-loading-button>
                                </div>
                                <div class="sign-actions">
                                    <!-- Buttons to start/stop signing process and clear queue -->
                                    <button
                                        id="clear-queue-button-queued-files"
                                        @click="${this.clearQueuedFiles}"
                                        ?disabled="${
                                            this.queuedFiles.size === 0 || this.signingProcessActive
                                        }"
                                        class="button">
                                        <dbp-icon name="trash" aria-hidden="true"></dbp-icon>
                                        ${i18n.t('official-pdf-upload.clear-all')}
                                    </button>
                                    <button
                                        id="start-signing-button"
                                        @click="${() => {
                                            void this.processSigningQueue();
                                        }}"
                                        ?disabled="${this.queuedFiles.size === 0}"
                                        class="button is-primary ${classMap({
                                            hidden: this.signingProcessActive,
                                        })}">
                                        <dbp-icon name="checkmark" aria-hidden="true"></dbp-icon>
                                        ${i18n.t(
                                            'official-pdf-upload.start-signing-process-button',
                                        )}
                                    </button>
                                    <!-- -->
                                    <button
                                        @click="${this.stopSigningProcess}"
                                        id="cancel-signing-process"
                                        class="button is-right ${classMap({
                                            hidden: !this.signingProcessActive,
                                        })}">
                                        <dbp-icon name="close" aria-hidden="true"></dbp-icon>
                                        ${i18n.t('official-pdf-upload.stop-signing-process-button')}
                                    </button>
                                </div>
                            </div>
                            <!-- List of queued files -->
                            <div class="control file-list">
                                <dbp-esign-tabulator-table
                                    id="table-queued-files"
                                    identifier="table-queued-files"
                                    class="table-queued-files"
                                    lang="${this.lang}"
                                    select-rows-enabled></dbp-esign-tabulator-table>
                            </div>
                            ${
                                this.anyPlacementMissing
                                    ? html`
                                          <div class="legend">
                                              <dbp-icon
                                                  name="warning-high"
                                                  aria-hidden="true"></dbp-icon>
                                              <span class="legend-description">
                                                  ${i18n.t('label-manual-positioning-missing')}
                                              </span>
                                          </div>
                                      `
                                    : ''
                            }
                            <!-- Text "queue empty" -->
                            <div
                                class="empty-queue control ${classMap({
                                    hidden: this.queuedFiles.size !== 0,
                                })}">
                                ${i18n.t('official-pdf-upload.queued-files-empty1')}
                                <br />
                                ${i18n.t('official-pdf-upload.queued-files-empty2')}
                            </div>
                        </div>
                        <!-- List of signed PDFs -->
                        <div
                            class="files-block signed-files field ${classMap({
                                hidden: this.signedFiles.size === 0,
                            })}">
                            <h3 class="section-title">
                                ${i18n.t('official-pdf-upload.signed-files-label')}
                            </h3>
                            <!-- Button to download all signed PDFs -->
                            <div class="field ${classMap({hidden: this.signedFiles.size === 0})}">
                                <div class="control tabulator-actions">
                                    <div class="table-actions">
                                        <dbp-loading-button
                                            id="expand-all-btn-signed-files"
                                            class="${classMap({
                                                hidden: this._isExpandHidden(
                                                    this.signedFilesTableExpanded,
                                                    this.signedFilesTableCollapsible,
                                                    this.signedFiles.size,
                                                ),
                                            })}"
                                            value="${i18n.t('qualified-pdf-upload.expand-all')}"
                                            @click="${() => {
                                                this.tableSignedFilesTable.expandAll();
                                                this.signedFilesTableExpanded = true;
                                            }}"
                                            title="${i18n.t('qualified-pdf-upload.expand-all')}">
                                            <dbp-icon
                                                name="chevron-down"
                                                aria-hidden="true"></dbp-icon>
                                            ${i18n.t('qualified-pdf-upload.expand-all')}
                                        </dbp-loading-button>

                                        <dbp-loading-button
                                            id="collapse-all-btn-signed-files"
                                            class="${classMap({
                                                hidden: this._isCollapseHidden(
                                                    this.signedFilesTableExpanded,
                                                    this.signedFilesTableCollapsible,
                                                    this.signedFiles.size,
                                                ),
                                            })}"
                                            value="${i18n.t('qualified-pdf-upload.collapse-all')}"
                                            @click="${() => {
                                                this.tableSignedFilesTable.collapseAll();
                                                this.signedFilesTableExpanded = false;
                                            }}"
                                            title="${i18n.t('qualified-pdf-upload.collapse-all')}">
                                            <dbp-icon
                                                name="chevron-up"
                                                aria-hidden="true"></dbp-icon>
                                            ${i18n.t('qualified-pdf-upload.collapse-all')}
                                        </dbp-loading-button>

                                        <dbp-loading-button
                                            id="select-all-btn-signed-files"
                                            class="${classMap({
                                                hidden: this.signedFilesTableAllSelected,
                                            })}"
                                            value="${i18n.t('qualified-pdf-upload.select-all')}"
                                            @click="${() => {
                                                this.signedFilesTableAllSelected = true;
                                                this.tableSignedFilesTable.selectAllRows();
                                            }}"
                                            title="${i18n.t('qualified-pdf-upload.select-all')}">
                                            <dbp-icon
                                                name="select-all"
                                                aria-hidden="true"></dbp-icon>
                                            ${i18n.t('qualified-pdf-upload.select-all')}
                                        </dbp-loading-button>

                                        <dbp-loading-button
                                            id="deselect-all-btn-signed-files"
                                            class="${classMap({
                                                hidden: !this.signedFilesTableAllSelected,
                                            })}"
                                            value="${i18n.t('qualified-pdf-upload.deselect-all')}"
                                            @click="${() => {
                                                this.signedFilesTableAllSelected = false;
                                                this.tableSignedFilesTable.deselectAllRows();
                                            }}"
                                            title="${i18n.t('qualified-pdf-upload.deselect-all')}">
                                            <dbp-icon
                                                name="deselect-all"
                                                aria-hidden="true"></dbp-icon>
                                            ${i18n.t('qualified-pdf-upload.deselect-all')}
                                        </dbp-loading-button>
                                    </div>
                                    <div class="signed-actions">
                                        <button
                                            id="clear-signed-files-btn"
                                            class="clear-signed-files button"
                                            @click="${this.clearSignedFiles}">
                                            <dbp-icon name="trash" aria-hidden="true"></dbp-icon>
                                            ${i18n.t('official-pdf-upload.clear-all')}
                                        </button>
                                        <dbp-loading-button
                                            id="zip-download-button"
                                            value="${i18n.t(
                                                'official-pdf-upload.download-zip-button',
                                            )}"
                                            title="${i18n.t(
                                                'official-pdf-upload.download-zip-button-tooltip',
                                            )}"
                                            class="zip-download-button"
                                            @click="${this.zipDownloadClickHandler}"
                                            type="is-primary">
                                            <dbp-icon name="download" aria-hidden="true"></dbp-icon>
                                            ${i18n.t('official-pdf-upload.download-zip-button')}
                                        </dbp-loading-button>
                                    </div>
                                </div>
                            </div>
                            <dbp-esign-tabulator-table
                                id="table-signed-files"
                                identifier="table-signed-files"
                                class="table-signed-files"
                                select-rows-enabled
                                lang="${this.lang}"></dbp-esign-tabulator-table>
                        </div>
                        <!-- List of errored files -->
                        <div
                            class="files-block error-files field ${classMap({
                                hidden: this.errorFiles.size === 0,
                            })}">
                            <h3 class="section-title">
                                ${i18n.t('official-pdf-upload.error-files-label')}
                            </h3>
                            <!-- Button to upload errored files again -->
                            <div class="field ${classMap({hidden: this.errorFiles.size === 0})}">
                                <div class="control tabulator-actions">
                                    <div class="table-actions">
                                        <dbp-loading-button
                                            id="expand-all-btn-failed-files"
                                            class="${classMap({
                                                hidden: this._isExpandHidden(
                                                    this.failedFilesTableExpanded,
                                                    this.failedFilesTableCollapsible,
                                                    this.errorFiles.size,
                                                ),
                                            })}"
                                            value="${i18n.t('qualified-pdf-upload.expand-all')}"
                                            @click="${() => {
                                                this.tableFailedFilesTable.expandAll();
                                                this.failedFilesTableExpanded = true;
                                            }}"
                                            title="${i18n.t('qualified-pdf-upload.expand-all')}">
                                            <dbp-icon
                                                name="chevron-down"
                                                aria-hidden="true"></dbp-icon>
                                            ${i18n.t('qualified-pdf-upload.expand-all')}
                                        </dbp-loading-button>

                                        <dbp-loading-button
                                            id="collapse-all-btn-failed-files"
                                            class="${classMap({
                                                hidden: this._isCollapseHidden(
                                                    this.failedFilesTableExpanded,
                                                    this.failedFilesTableCollapsible,
                                                    this.errorFiles.size,
                                                ),
                                            })}"
                                            value="${i18n.t('qualified-pdf-upload.collapse-all')}"
                                            @click="${() => {
                                                this.tableFailedFilesTable.collapseAll();
                                                this.failedFilesTableExpanded = false;
                                            }}"
                                            title="${i18n.t('qualified-pdf-upload.collapse-all')}">
                                            ${i18n.t('qualified-pdf-upload.collapse-all')}
                                        </dbp-loading-button>

                                        <dbp-loading-button
                                            id="select-all-btn-failed-files"
                                            class="${classMap({
                                                hidden: this.failedFilesTableAllSelected,
                                            })}"
                                            value="${i18n.t('qualified-pdf-upload.select-all')}"
                                            @click="${() => {
                                                this.failedFilesTableAllSelected = true;
                                                this.tableFailedFilesTable.selectAllRows();
                                            }}"
                                            title="${i18n.t('qualified-pdf-upload.select-all')}">
                                            <dbp-icon
                                                name="select-all"
                                                aria-hidden="true"></dbp-icon>
                                            ${i18n.t('qualified-pdf-upload.select-all')}
                                        </dbp-loading-button>

                                        <dbp-loading-button
                                            id="deselect-all-btn-failed-files"
                                            class="${classMap({
                                                hidden: !this.failedFilesTableAllSelected,
                                            })}"
                                            value="${i18n.t('qualified-pdf-upload.deselect-all')}"
                                            @click="${() => {
                                                this.failedFilesTableAllSelected = false;
                                                this.tableFailedFilesTable.deselectAllRows();
                                            }}"
                                            title="${i18n.t('qualified-pdf-upload.deselect-all')}">
                                            <dbp-icon
                                                name="deselect-all"
                                                aria-hidden="true"></dbp-icon>
                                            ${i18n.t('qualified-pdf-upload.deselect-all')}
                                        </dbp-loading-button>
                                    </div>
                                    <div class="failed-actions">
                                        <button
                                            id="clear-error-files-btn"
                                            @click="${this.clearErrorFiles}"
                                            class="clear-signed-files button">
                                            <dbp-icon name="trash" aria-hidden="true"></dbp-icon>
                                            ${i18n.t('official-pdf-upload.clear-all')}
                                        </button>
                                        <dbp-loading-button
                                            id="re-upload-all-button"
                                            ?disabled="${this.signingProcessActive}"
                                            value="${i18n.t(
                                                'official-pdf-upload.re-upload-all-button',
                                            )}"
                                            title="${i18n.t(
                                                'official-pdf-upload.re-upload-all-button-title',
                                            )}"
                                            class="is-right"
                                            @click="${this.reUploadClickHandler}"
                                            type="is-primary">
                                            <dbp-icon name="reload" aria-hidden="true"></dbp-icon>
                                            ${i18n.t('official-pdf-upload.re-upload-all-button')}
                                        </dbp-loading-button>
                                    </div>
                                </div>
                            </div>
                            <dbp-esign-tabulator-table
                                id="table-failed-files"
                                identifier="table-failed-files"
                                class="table-failed-files"
                                select-rows-enabled
                                lang="${this.lang}"></dbp-esign-tabulator-table>
                        </div>
                    </div>
                    <div class="modal-container">
                        <!-- PDF preview -->
                        <dbp-modal
                            id="pdf-preview"
                            modal-id="pdf-preview-modal"
                            sticky-footer
                            class="modal--pdf-preview"
                            title="${
                                this.withSigBlock
                                    ? i18n.t('official-pdf-upload.signature-placement-label')
                                    : i18n.t('official-pdf-upload.preview-label')
                            }">
                            <div slot="header" class="header"></div>
                            <div slot="content">
                                <dbp-pdf-preview
                                    subscribe="auth"
                                    lang="${this.lang}"
                                    allow-signature-rotation
                                    hide-footer-buttons
                                    entry-point-url="${this.entryPointUrl}"
                                    profile-id="${this.selectedProfile}"
                                    preview-scale="0.735"
                                    profile-lang="${this.getLanguageOfSelectedProfile()}"
                                    ?signature-invisible="${this.getInvisibilityOfSelectedProfile()}"
                                    @dbp-pdf-preview-accept="${this.storePDFData}"
                                    @dbp-pdf-preview-cancel="${this.hidePDF}"></dbp-pdf-preview>
                            </div>
                            <div slot="footer" class="sticky-footer">
                                <button
                                    class="button is-secondary"
                                    id="cancel-signature-button"
                                    @click="${() => this.cancelPDFPreview()}"
                                    title="${i18n.t('button-close-text')}">
                                    <dbp-icon name="close" aria-hidden="true"></dbp-icon>
                                    ${i18n.t('button-cancel-text')}
                                </button>
                                <button
                                    class="button is-primary"
                                    id="save-signature-button"
                                    @click="${() => this.acceptPDFPreview()}">
                                    <dbp-icon name="save" aria-hidden="true"></dbp-icon>
                                    ${i18n.t('pdf-preview.save')}
                                </button>
                            </div>
                        </dbp-modal>
                        <!-- Annotation view -->
                        <dbp-modal
                            id="annotation-view"
                            modal-id="annotation-view-modal"
                            class="modal--annotation-view ${classMap({
                                hidden: !this.isAnnotationViewVisible,
                            })}"
                            title="${i18n.t('official-pdf-upload.annotation-view-label')}">
                            <div slot="header" class="header">
                                <div class="modal-notification">
                                    <dbp-notification
                                        id="dbp-modal-notification-annotation"
                                        inline
                                        lang="${this.lang}"></dbp-notification>
                                </div>
                                <div class="filename">
                                    <span>
                                        <strong>
                                            ${
                                                this.annotationEntry?.file !== undefined
                                                    ? this.annotationEntry.file.name
                                                    : ''
                                            }
                                        </strong>
                                        (${humanFileSize(
                                            this.annotationEntry?.file !== undefined
                                                ? this.annotationEntry.file.size
                                                : 0,
                                        )})
                                    </span>
                                    <p class="annotation-text">
                                        You can define additional text to be included in the
                                        signature.
                                    </p>
                                </div>
                            </div>
                            <div slot="content">
                                <dbp-pdf-annotation-view
                                    lang="${this.lang}"
                                    @dbp-pdf-annotations-save="${this.processAnnotationEvent}"
                                    @dbp-pdf-annotations-cancel="${
                                        this.processAnnotationCancelEvent
                                    }"></dbp-pdf-annotation-view>
                            </div>
                        </dbp-modal>
                        <!-- File upload progress -->
                        <div
                            id="upload-progress"
                            class="field notification is-info ${classMap({
                                hidden: !this.uploadInProgress,
                            })}">
                            <dbp-mini-spinner></dbp-mini-spinner>
                            <strong>${this.uploadStatusFileName}</strong>
                            ${this.uploadStatusText}
                        </div>
                    </div>
                </div>
            </div>
            <div
                class="notification is-warning ${classMap({
                    hidden: this.isLoggedIn() || this.isLoading(),
                })}">
                ${i18n.t('error-login-message')}
                <a href="#" @click="${this._onLoginClicked}">${i18n.t('error-login-link')}</a>
            </div>
            <div
                class="notification is-danger ${classMap({
                    hidden:
                        this.hasSignaturePermissions() || !this.isLoggedIn() || this.isLoading(),
                })}">
                ${i18n.t('error-permission-message-official')}
            </div>
            <div class="${classMap({hidden: !this.isLoading()})}">
                <dbp-mini-spinner></dbp-mini-spinner>
            </div>
            <dbp-file-sink
                id="file-sink"
                context="${i18n.t('official-pdf-upload.save-field-label', {
                    count: this.signedFilesToDownload,
                })}"
                filename="signed-documents.zip"
                subscribe="initial-file-handling-state:initial-file-handling-state,clipboard-files:clipboard-files,nextcloud-store-session:nextcloud-store-session"
                enabled-targets="${this.fileHandlingEnabledTargets}"
                nextcloud-auth-url="${this.nextcloudWebAppPasswordURL}"
                nextcloud-web-dav-url="${this.nextcloudWebDavURL}"
                nextcloud-name="${this.nextcloudName}"
                nextcloud-file-url="${this.nextcloudFileURL}"
                lang="${this.lang}"></dbp-file-sink>
        `;
    }
}

commonUtils.defineCustomElement('dbp-official-signature-pdf-upload', OfficialSignaturePdfUpload);
