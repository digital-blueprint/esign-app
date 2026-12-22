import {createInstance} from './i18n.js';
import {css, html} from 'lit';
import {classMap} from 'lit/directives/class-map.js';
import {live} from 'lit/directives/live.js';
import {LangMixin, ScopedElementsMixin, AuthMixin} from '@dbp-toolkit/common';
import DBPLitElement from '@dbp-toolkit/common/dbp-lit-element';
import {MiniSpinner, Icon} from '@dbp-toolkit/common';
import {importPdfJs, getPdfJsDocument} from '@dbp-toolkit/pdf-viewer';
import * as commonStyles from '@dbp-toolkit/common/styles';
import {readBinaryFileContent, getAnnotationType, pdfasPosition2fabricjs} from './utils.js';
import {send} from '@dbp-toolkit/common/notification';
import {humanFileSize} from '@dbp-toolkit/common/i18next.js';

/** @typedef {import('fabric').Canvas} FabricCanvas */
/** @typedef {import('fabric').FabricImage} FabricImage */
/** @typedef {typeof import('fabric')} FabricModule */
/** @typedef {import('pdfjs-dist').PDFDocumentProxy} PDFDocumentProxy */
/** @typedef {HTMLCanvasElement} PdfCanvas */

/**
 * The resolution (in DPI) we request the signature placeholder preview image at.
 * The PDF coordinate system uses 72 DPI (1pt = 1px), so the returned image is
 * PREVIEW_RESOLUTION_DPI / 72 times larger than the PDF-space size and needs to
 * be scaled down accordingly when placing it on the canvas.
 */
const PREVIEW_RESOLUTION_DPI = 72 * 3;
const PDF_DPI = 72;

/**
 * PdfPreview web component
 */
export class PdfPreview extends AuthMixin(
    LangMixin(ScopedElementsMixin(DBPLitElement), createInstance),
) {
    constructor() {
        super();
        /** @type {PDFDocumentProxy|null} */
        this.pdfDoc = null;
        this.currentPage = 0;
        this.totalPages = 0;
        this.isShowPage = false;
        this.isPageLoaded = false;
        this.showErrorMessage = false;
        this.isPageRenderingInProgress = false;
        this.isShowPlacement = true;
        /** @type {PdfCanvas|null} */
        this.canvas = null;
        /** @type {FabricCanvas|null} */
        this.fabricCanvas = null;
        this.canvasToPdfScale = 1.0;
        this.previewScale = 0.5;
        this.currentPageOriginalHeight = 0;
        this.entryPointUrl = '';
        this.profileId = '';
        this.border_width = 2;
        this.allowSignatureRotation = false;
        this.signaturePlacementMode = 'manual';
        this.showSignaturePlacementDescription = false;
        this.annotations = [];
        this.viewOnly = false;
        this.viewOnlyPlacementPage = null;
        /** @type {FabricModule|null} */
        this.fabric = null;
        this.profileLanguage = '';
        this.signatureInvisible = false;
        this.hideFooterButtons = false;
        /** @type {FabricImage|null} */
        this.previewImage = null;
        this.fakeAnnotations = false;

        this._onWindowResize = this._onWindowResize.bind(this);
    }

    static get scopedElements() {
        return {
            'dbp-mini-spinner': MiniSpinner,
            'dbp-icon': Icon,
        };
    }

    /**
     * See: https://lit-element.polymer-project.org/guide/properties#initialize
     */
    static get properties() {
        return {
            ...super.properties,
            currentPage: {type: Number, attribute: false},
            totalPages: {type: Number, attribute: false},
            isShowPage: {type: Boolean, attribute: false},
            isPageRenderingInProgress: {type: Boolean, attribute: false},
            isPageLoaded: {type: Boolean, attribute: false},
            showErrorMessage: {type: Boolean, attribute: false},
            isShowPlacement: {type: Boolean, attribute: false},
            entryPointUrl: {type: String, attribute: 'entry-point-url'},
            profileId: {type: String, attribute: 'profile-id'},
            allowSignatureRotation: {type: Boolean, attribute: 'allow-signature-rotation'},
            previewScale: {type: Number, attribute: 'preview-scale'},
            hideFooterButtons: {type: Boolean, attribute: 'hide-footer-buttons'},
            showSignaturePlacementDescription: {type: Boolean},
            signaturePlacementMode: {type: String, attribute: false},
            annotations: {type: Array, attribute: false},
            viewOnly: {type: Boolean, attribute: false},
            profileLanguage: {type: String, attribute: 'profile-lang'},
            signatureInvisible: {type: Boolean, attribute: 'signature-invisible', reflect: true},
        };
    }

    _onWindowResize() {
        void this.showPage(this.currentPage);
    }

    _onMouseUp(event) {
        // Re-dispatch the event over the shadowRoot.
        // Firefox block events in dialog opened with showModal().
        // Fabric add event listeners to the document, so we need to re-dispatch the event over the shadowRoot.
        const clonedEvent = new event.constructor(event.type, {
            bubbles: true,
            composed: true,
            cancelable: event.cancelable,
        });
        this.shadowRoot?.dispatchEvent(clonedEvent);
    }

    disconnectedCallback() {
        if (this.fabricCanvas !== null) {
            this.fabricCanvas.removeListeners();
            this.fabricCanvas = null;
        }
        window.removeEventListener('resize', this._onWindowResize);
        super.disconnectedCallback();
    }

    connectedCallback() {
        super.connectedCallback();

        window.addEventListener('resize', this._onWindowResize);

        void this.updateComplete.then(async () => {
            this.fabric = await import('fabric');
            if (this.profileId) {
                await this.createFabric();
            }
        });
    }

    /**
     * Builds the URL of the signature placeholder preview image for the
     * current profile, requesting it at PREVIEW_RESOLUTION_DPI.
     *
     * @returns {string}
     */
    getPreviewImageUrl() {
        return (
            this.entryPointUrl +
            '/esign/preview/' +
            encodeURIComponent(this.profileId) +
            '?resolution=' +
            encodeURIComponent(PREVIEW_RESOLUTION_DPI)
        );
    }

    get authenticatedUser() {
        if (this.auth === null) {
            throw new Error('Authentication is required');
        }
        return this.auth;
    }

    getFabric() {
        if (this.fabric === null) {
            throw new Error('Fabric is not initialized');
        }
        return this.fabric;
    }

    getFabricCanvas() {
        if (this.fabricCanvas === null) {
            throw new Error('Fabric canvas is not initialized');
        }
        return this.fabricCanvas;
    }

    getCanvas() {
        if (this.canvas === null) {
            throw new Error('PDF canvas is not initialized');
        }
        return this.canvas;
    }

    update(changedProperties) {
        super.update(changedProperties);
        changedProperties.forEach((oldValue, propName) => {
            switch (propName) {
                case 'profileId':
                    void this.updateComplete.then(async () => {
                        if (this.fabric && this.profileId && this.auth) {
                            if (this.fabricCanvas) {
                                this.isShowPlacement = true;
                                await this.fabricCanvas.dispose();

                                // reset annotations
                                this.annotations = [];
                            }
                            await this.createFabric();
                        }
                    });
                    break;
            }
        });
    }

    async fetchPreviewImage() {
        /** @type {{annotations: object[]}} */
        let body = {annotations: []};

        this.annotations.forEach((annotation) => {
            body['annotations'].push({
                [getAnnotationType(annotation.annotationType).name[this.profileLanguage]]:
                    annotation.value,
            });
        });

        const res = await fetch(this.getPreviewImageUrl(), {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${this.authenticatedUser.token}`,
                'Content-Type': `application/json`,
            },
            body: JSON.stringify(body),
        });
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        let image = await this.getFabric().FabricImage.fromURL(url);
        URL.revokeObjectURL(url);

        return image;
    }

    // same as fetchPreviewImage but with GET
    // this should only fetch the base image, no annotations added
    // this function is needed to see if we need to fake the annotations in js or if they are included in the image
    async getPreviewImage() {
        const res = await fetch(this.getPreviewImageUrl(), {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${this.authenticatedUser.token}`,
            },
        });
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        let image = await this.getFabric().FabricImage.fromURL(url);
        URL.revokeObjectURL(url);

        return image;
    }

    stylePreviewImage(image) {
        // add a red border around the signature placeholder
        image.set({
            stroke: '#e4154b',
            strokeWidth: this.border_width,
            strokeUniform: true,
            centeredRotation: true,
            originX: 'left',
            originY: 'top',
        });

        // disable controls, we currently don't want resizing and do rotation with a button
        image.hasControls = false;

        return image;
    }

    async createFabric() {
        this.canvas = this._('#pdf-canvas');
        const fabric = this.getFabric();

        // add fabric.js canvas for signature positioning
        // , {stateful : true}
        // selection is turned off because it makes troubles on mobile devices
        let fabricCanvas = /** @type {HTMLCanvasElement} */ (this._('#fabric-canvas'));

        // Re-dispatch the event over the shadowRoot.
        // Firefox block events in dialog opened with showModal().
        // Fabric add event listeners to the document, so we need to re-dispatch the event over the shadowRoot.
        this._('#pdf-main-container').addEventListener('mouseup', this._onMouseUp.bind(this));

        const canvas = new fabric.Canvas(fabricCanvas, {
            selection: false,
            allowTouchScrolling: true,
            enableRetinaScaling: true,
        });
        this.fabricCanvas = canvas;

        canvas.clear();

        if (!this.signatureInvisible) {
            // TODO remove code for local placeholder as soon as we can fetch the qualified one as well
            // add signature image
            let image = await this.fetchPreviewImage();
            image = this.stylePreviewImage(image);
            this.previewImage = image;

            // use a high-quality resize filter to avoid aliasing artifacts when scaling the image down
            image.resizeFilter = new fabric.filters.Resize({
                resizeType: 'lanczos',
                lanczosLobes: 3,
            });

            // we will resize the image when the initial pdf page is loaded
            canvas.add(image);

            canvas.on({
                'object:moving': function (e) {
                    e.target.opacity = 0.5;
                },
                'object:modified': function (e) {
                    e.target.opacity = 1;
                },
            });

            // disallow moving of signature outside of canvas boundaries
            canvas.on('object:moving', (e) => {
                let obj = e.target;
                obj.setCoords();
                this.enforceCanvasBoundaries(obj);
            });

            // TODO: prevent scaling the signature in a way that it is crossing the canvas boundaries
            // it's very hard to calculate the way back from obj.scaleX and obj.translateX
            // obj.getBoundingRect() will not be updated in the object:scaling event, it is only updated after the scaling is done
            // this.fabricCanvas.observe('object:scaling', function (e) {
            //     let obj = e.target;
            //
            //     console.log(obj);
            //     console.log(obj.scaleX);
            //     console.log(obj.translateX);
            // });
        }
    }

    enforceCanvasBoundaries(obj) {
        // top-left corner
        if (obj.getBoundingRect().top < 0 || obj.getBoundingRect().left < 0) {
            obj.top = Math.max(obj.top, obj.top - obj.getBoundingRect().top);
            obj.left = Math.max(obj.left, obj.left - obj.getBoundingRect().left);
        }

        // bottom-right corner
        if (
            obj.getBoundingRect().top + obj.getBoundingRect().height > obj.canvas.height ||
            obj.getBoundingRect().left + obj.getBoundingRect().width > obj.canvas.width
        ) {
            obj.top = Math.min(
                obj.top,
                obj.canvas.height -
                    obj.getBoundingRect().height +
                    obj.top -
                    obj.getBoundingRect().top,
            );
            obj.left = Math.min(
                obj.left,
                obj.canvas.width -
                    obj.getBoundingRect().width +
                    obj.left -
                    obj.getBoundingRect().left,
            );
        }
    }

    async onPageNumberChanged(e) {
        let obj = e.target;
        const page_no = parseInt(obj.value);

        if (page_no > 0 && page_no <= this.totalPages) {
            await this.showPage(page_no);
        }
    }

    /**
     * Initialize and load the PDF
     *
     * @param entry
     * @param isShowPlacement
     * @param viewOnly
     */
    async showEntry(entry, isShowPlacement = false, viewOnly = false) {
        // store current entry so the render template can show filename/filesize
        this.previewEntry = entry;
        this.isPageLoaded = false; // prevent redisplay of previous pdf
        this.showErrorMessage = false;
        this.annotations = entry.annotations || [];
        this.viewOnly = viewOnly;
        this.viewOnlyPlacementPage = null;
        const placementMode =
            !viewOnly && entry.placementMode === 'auto' ? 'manual' : entry.placementMode;
        let placementData = {};

        if (!this.signatureInvisible) {
            this.fabric = await import('fabric');

            // check if GET and POST return different sized images if annotations are given
            // that would indicate that pdf-as does not support user_text in previewImages yet
            let getImage = await this.getPreviewImage();
            /** @type {FabricImage|null} */
            let postImage = null;
            try {
                postImage = await this.fetchPreviewImage();
            } catch (e) {
                console.warn(e);
            }

            if (
                postImage === null ||
                (this.annotations.length !== 0 && getImage.height === postImage.height)
            ) {
                // if the images are the same size, then fake user_text in js with fabric
                this.getFabricCanvas().on('object:moving', () => {
                    void this.updateAnnotationTexts();
                });
                this.fakeAnnotations = true;
            }

            // add new image to canvas
            let image = postImage !== null ? postImage : getImage;
            image = this.stylePreviewImage(image);

            // always remove old previewImage and fetch new one
            if (
                this.previewImage === null ||
                (postImage !== null && this.previewImage.height !== postImage.height)
            ) {
                this.getFabricCanvas().clear();
                this.getFabricCanvas().add(image);
                this.previewImage = image;
            } else if (this.previewImage !== null) {
                this.previewImage.set({
                    flipX: false,
                    flipY: false,
                });
            }
        }

        // Capture the signature image *after* a new one has (possibly) been
        // added above, so the placement data below is applied to the image that
        // is actually on the canvas (getSignatureRect() returns this.previewImage).
        const item = this.signatureInvisible ? null : this.getSignatureRect();

        const hasManualPlacement =
            placementMode === 'manual' && entry.signaturePlacement !== undefined;

        if (!viewOnly) {
            if (placementMode === 'manual') {
                if (entry.signaturePlacement !== undefined) {
                    placementData = {
                        signaturePlacementMode: 'manual',
                        ...entry.signaturePlacement,
                    };
                }
            } else {
                placementData = {signaturePlacementMode: placementMode};
            }
        } else if (hasManualPlacement) {
            // In view-only mode with manual placement, load placement data to show the overlay
            placementData = {
                signaturePlacementMode: 'manual',
                ...entry.signaturePlacement,
            };
            this.viewOnlyPlacementPage = entry.signaturePlacement.currentPage ?? null;
        }

        this.setPositionType(placementMode);

        // In view-only mode, set fabric canvas interactivity based on whether overlay is shown
        if (this.fabricCanvas) {
            const isInteractive = !viewOnly;
            this.fabricCanvas.selection = isInteractive;
            this.fabricCanvas.forEachObject((obj) => {
                obj.selectable = isInteractive;
                obj.evented = isInteractive;
            });
            // For the signature image (index 0), also lock movement in view-only
            const sig = this.fabricCanvas.item(0);
            if (sig) {
                sig.lockMovementX = viewOnly;
                sig.lockMovementY = viewOnly;
            }
        }

        // Just preview the pdf
        if (Object.keys(placementData).length === 0 || !this.signatureInvisible) {
            this.showSignaturePlacementDescription = false;
        }

        if (Object.keys(placementData).length !== 0 && !this.signatureInvisible) {
            // move signature if placementData was set
            if (item !== null) {
                if (placementData['scaleX'] !== undefined) {
                    item.set('scaleX', placementData['scaleX'] * this.canvasToPdfScale);
                }
                if (placementData['scaleY'] !== undefined) {
                    item.set('scaleY', placementData['scaleY'] * this.canvasToPdfScale);
                }
                if (placementData['left'] !== undefined) {
                    item.set('left', placementData['left'] * this.canvasToPdfScale);
                }
                if (placementData['top'] !== undefined) {
                    item.set('top', placementData['top'] * this.canvasToPdfScale);
                }
                if (placementData['angle'] !== undefined) {
                    item.set('angle', placementData['angle']);
                }
            }
        }

        // Show the fabric overlay when: editing mode (isShowPlacement) OR view-only with manual placement
        this.isShowPlacement = viewOnly ? hasManualPlacement : isShowPlacement;
        this.isShowPage = true;

        const data = await readBinaryFileContent(entry.file);

        // get handle of pdf document
        try {
            let pdfjs = await importPdfJs();
            const pdfDoc = await getPdfJsDocument(pdfjs, {data: data, isEvalSupported: false})
                .promise;
            this.pdfDoc = pdfDoc;
            this.totalPages = pdfDoc.numPages;
        } catch (error) {
            console.error(error);
            this.showErrorMessage = true;
            return;
        }

        let page = placementData.currentPage || 1;
        // if the placementData has no values we want to initialize the signature position
        let initSignature = placementData['scaleX'] === undefined;

        // A fixed PDF-AS position (x/y/width/rotation/page as sent to the signing API)
        if (entry.signaturePosition !== undefined && item !== null) {
            page = await this.applyPdfAsPosition(item, entry.signaturePosition);
            initSignature = false;
        }

        // show the first page
        await this.showPage(page, initSignature);

        this.isPageLoaded = true;

        // needed here to reset user_text back under image correctly after manual placement has already been done
        // and after the annotations were changed
        if (this.fakeAnnotations) {
            void this.updateAnnotationTexts();
        }

        // fix width adaption after "this.isPageLoaded = true"
        await this.showPage(page);
    }

    /**
     * Places the signature image according to a PDF-AS position, the same
     * format that is passed to the signing API (origin bottom-left, in pt).
     *
     * @param {FabricImage} item
     * @param {{x: number, y: number, width?: number, rotation?: number, page?: number}} position
     * @returns {Promise<number>} the page number of the signature
     */
    async applyPdfAsPosition(item, position) {
        if (this.pdfDoc === null) {
            throw new Error('PDF is not loaded');
        }
        const pageNumber = Math.min(Math.max(Number(position.page ?? 1), 1), this.totalPages);
        const pdfPage = await this.pdfDoc.getPage(pageNumber);
        const pageHeight = pdfPage.getViewport({scale: 1}).height;

        // Without a width PDF-AS uses the profile default, which matches the preview image
        const imageWidth = item.get('width');
        const imageHeight = item.get('height');
        const defaultWidth = imageWidth * (PDF_DPI / PREVIEW_RESOLUTION_DPI);
        const placement = pdfasPosition2fabricjs(
            {...position, page: pageNumber},
            pageHeight,
            defaultWidth,
            imageHeight / imageWidth,
        );

        // fabric coordinates are in canvas units and include the border,
        // see sendAcceptEvent() for the reverse
        const scale = this.canvasToPdfScale;
        const border = this.border_width / 2;
        let left = placement.left * scale;
        let top = placement.top * scale;
        if (placement.angle === 0) {
            left -= border;
            top -= border;
        } else if (placement.angle === 90) {
            left += border;
            top -= border;
        } else if (placement.angle === 180) {
            left += border;
            top += border;
        } else if (placement.angle === 270) {
            left -= border;
            top += border;
        }

        const imageScale = (placement.width / imageWidth) * scale;
        item.set({
            scaleX: imageScale,
            scaleY: imageScale,
            angle: placement.angle,
            originX: 'left',
            originY: 'top',
            left: left,
            top: top,
        });
        item.setCoords();

        this.viewOnlyPlacementPage = pageNumber;

        return pageNumber;
    }

    /**
     * @returns {FabricImage}
     */
    getSignatureRect() {
        if (this.previewImage === null) {
            throw new Error('Signature preview is not initialized');
        }
        return this.previewImage;
    }

    /**
     * Update or create annotation text objects below the signature seal
     */
    async updateAnnotationTexts() {
        const fabric = await import('fabric');
        const signature = this.getSignatureRect();
        const canvas = this.getFabricCanvas();

        // Remove existing annotation text objects (items beyond index 0)
        const objectsToRemove = [];
        canvas.forEachObject((obj) => {
            if (obj !== signature) {
                objectsToRemove.push(obj);
            }
        });
        objectsToRemove.forEach((obj) => canvas.remove(obj));

        if (!this.annotations || this.annotations.length === 0) {
            canvas.renderAll();
            return;
        }

        // Get signature position and size (bounding rect gives the actual visual bounds)
        const sigBoundingRect = signature.getBoundingRect();
        const fontSize = 7;
        const lineHeight = fontSize + 3;
        const innerPadding = 4;
        const rowSpacing = 2;
        const columnGap = 8;

        // Start position: directly below the signature seal, no margin
        const wholeBoxTop = sigBoundingRect.top + sigBoundingRect.height;
        const wholeBoxLeft = sigBoundingRect.left;
        const wholeBoxWidth = sigBoundingRect.width; // Same width as signature seal

        // Divide the width: left box (~18%) for logo/seal, right box (~82%) for annotations
        const leftBoxWidth = wholeBoxWidth * 0.18;
        const rightBoxWidth = wholeBoxWidth * 0.82;

        const annotationBoxTop = wholeBoxTop;
        const annotationBoxLeft = wholeBoxLeft + leftBoxWidth;
        const annotationBoxWidth = rightBoxWidth;

        let currentTop = annotationBoxTop + innerPadding;
        const textLeft = wholeBoxLeft + innerPadding;

        // First pass: create all label text objects and find maximum label width
        const labelData = [];
        let maxLabelWidth = 0;

        for (const annotation of this.annotations) {
            if (!annotation.value || annotation.value.trim() === '') {
                continue;
            }

            const annotationTypeData = getAnnotationType(annotation.annotationType);
            const label = annotationTypeData ? annotationTypeData.name[this.profileLanguage] : '';

            // Create temporary text objects to measure width
            const labelText = new fabric.Text(`${label}`, {
                fontSize: fontSize,
                fontFamily: 'Arial, sans-serif',
                fontWeight: 'bold',
            });

            const labelWidth = labelText.width;
            maxLabelWidth = Math.max(maxLabelWidth, labelWidth);

            labelData.push({
                annotation,
                label,
            });
        }

        // Second pass: create all text objects with aligned values
        const textObjects = [];
        const borderLines = [];
        let tempTop = currentTop;
        const valueLeft = textLeft + maxLabelWidth + columnGap;
        const rowHeight = lineHeight * 2 + rowSpacing;

        for (let i = 0; i < labelData.length; i++) {
            const {annotation, label} = labelData[i];

            // Create German label text (bold, first line on left)
            const labelText = new fabric.Text(`${label}`, {
                left: textLeft,
                top: tempTop,
                fontSize: fontSize,
                fill: '#000000',
                selectable: false,
                evented: false,
                fontFamily: 'Arial, sans-serif',
                fontWeight: 'bold',
                originX: 'left',
                originY: 'top',
            });

            // Create value text (positioned at aligned column, vertically centered)
            const valueText = new fabric.Text(annotation.value, {
                left: valueLeft,
                top: tempTop + lineHeight / 2,
                fontSize: fontSize,
                fill: '#000000',
                selectable: false,
                evented: false,
                fontFamily: 'Arial, sans-serif',
                fontWeight: 'normal',
                originX: 'left',
                originY: 'top',
            });

            textObjects.push({labelText, valueText});

            // Add horizontal border between rows (except after the last row)
            if (i < labelData.length - 1) {
                const horizontalLine = new fabric.Line(
                    [
                        annotationBoxLeft,
                        tempTop + rowHeight - rowSpacing / 2,
                        annotationBoxLeft + annotationBoxWidth,
                        tempTop + rowHeight - rowSpacing / 2,
                    ],
                    {
                        stroke: '#000000',
                        strokeWidth: 1,
                        selectable: false,
                        evented: false,
                    },
                );
                borderLines.push(horizontalLine);
            }

            tempTop += rowHeight;
        }

        // Calculate border dimensions
        const borderHeight = tempTop - currentTop + innerPadding;

        // Add vertical border between label and value columns
        const verticalLineX = valueLeft - columnGap / 2;
        const verticalLine = new fabric.Line(
            [verticalLineX, wholeBoxTop, verticalLineX, wholeBoxTop + borderHeight],
            {
                stroke: '#000000',
                strokeWidth: 1,
                selectable: false,
                evented: false,
            },
        );

        // Create right border rectangle for annotations
        const rightBorder = new fabric.Rect({
            left: wholeBoxLeft,
            top: annotationBoxTop,
            width: annotationBoxWidth + leftBoxWidth,
            height: borderHeight,
            fill: 'transparent',
            stroke: '#000000',
            strokeWidth: 1,
            selectable: false,
            evented: false,
            originX: 'left',
            originY: 'top',
        });

        canvas.add(rightBorder);

        // Add vertical line between labels and values
        canvas.add(verticalLine);

        // Add horizontal lines between rows
        for (const line of borderLines) {
            canvas.add(line);
        }

        // Add all text objects to canvas
        for (const {labelText, valueText} of textObjects) {
            canvas.add(labelText);
            canvas.add(valueText);
        }

        canvas.renderAll();
    }

    /**
     * Load and render specific page of the PDF
     *
     * @param pageNumber
     * @param initSignature
     */
    async showPage(pageNumber, initSignature = false) {
        // we need to wait until the last rendering is finished
        if (this.isPageRenderingInProgress || this.pdfDoc === null) {
            return;
        }
        const pdfDoc = this.pdfDoc;

        this.isPageRenderingInProgress = true;
        this.currentPage = pageNumber;

        // In view-only mode, only show the fabric overlay on the page the annotation was placed on
        if (this.viewOnly && this.viewOnlyPlacementPage !== null) {
            this.isShowPlacement = pageNumber === this.viewOnlyPlacementPage;
        }

        try {
            // get handle of page
            await pdfDoc.getPage(pageNumber).then(async (page) => {
                const canvas = this.getCanvas();
                const fabricCanvas = this.getFabricCanvas();
                // original width of the pdf page at scale 1 in pt
                const originalViewport = page.getViewport({scale: 1});
                this.currentPageOriginalHeight = originalViewport.height;

                // Determine the width of the grid column that holds the canvas.
                // We can't measure #column-wrapper directly
                // because on the first showPage() call .pdf-container is still
                // display:none (isPageLoaded === false), so its children report a
                // clientWidth of 0, which would collapse the signature image to
                // zero size. Instead we derive the column width from
                // #pdf-main-container, which is always laid out and is the query
                // container (container-name: pdf-preview) that drives the layout.
                // This mirrors the .pdf-container grid (grid-template-columns:
                // repeat(2, minmax(0, 1fr));
                // gap: 20px; padding-right: 10px).
                const GRID_GAP = 20;
                const GRID_PADDING_RIGHT = 10;
                // Keep this in sync with the @container pdf-preview breakpoint below.
                const NARROW_BREAKPOINT = 650;
                const containerWidth = this._('#pdf-main-container').clientWidth;

                let canvasColumnWidth;
                if (this.viewOnly || containerWidth <= NARROW_BREAKPOINT) {
                    // In view-only mode the meta column is hidden and in the narrow
                    // layout the grid collapses to a single column, so in both cases
                    // the canvas spans the full container width.
                    canvasColumnWidth = containerWidth - GRID_PADDING_RIGHT;
                } else {
                    // Half of the available width after gap and right padding.
                    const available = containerWidth - GRID_GAP - GRID_PADDING_RIGHT;
                    canvasColumnWidth = available * (3 / 5);
                }

                // Limit the width so the (roughly A4) page still fits vertically.
                const availableHeight = window.innerHeight;
                const maxWidthFromHeight = availableHeight * (210 / 297); // A4-Ratio
                let width = Math.min(canvasColumnWidth, maxWidthFromHeight);

                // render the canvas backing store at the device pixel ratio so
                // the rasterized PDF page stays sharp on HiDPI/retina displays,
                // while keeping the logical (CSS) size as our coordinate system
                const dpr = window.devicePixelRatio || 1;

                const oldScale = this.canvasToPdfScale;

                // the logical scale between the (CSS) canvas and the PDF page
                this.canvasToPdfScale = width / originalViewport.width;

                // logical size of the canvas (in CSS px, matching PDF-space via
                // canvasToPdfScale)
                const logicalWidth = width;
                const logicalHeight = page.getViewport({scale: this.canvasToPdfScale}).height;

                // fabric works in logical (CSS) coordinates; it applies the
                // device pixel ratio internally via enableRetinaScaling
                fabricCanvas.setDimensions({
                    width: logicalWidth,
                    height: logicalHeight,
                });

                // get viewport to render the PDF page at the device resolution
                const viewport = page.getViewport({scale: this.canvasToPdfScale * dpr});

                // the pdf canvas backing store is at device resolution, but it is
                // displayed at the logical size via CSS
                canvas.width = viewport.width;
                canvas.height = viewport.height;
                canvas.style.width = logicalWidth + 'px';
                canvas.style.height = logicalHeight + 'px';

                // setting page loader height for smooth experience
                this._('#page-loader').style.height = logicalHeight + 'px';
                this._('#page-loader').style.lineHeight = logicalHeight + 'px';

                // page is rendered on <canvas> element
                const canvasContext = canvas.getContext('2d');
                if (canvasContext === null) {
                    throw new Error('Unable to create PDF canvas context');
                }
                const render_context = {
                    canvas,
                    canvasContext,
                    viewport: viewport,
                };

                // set the initial position of the signature
                if (initSignature && !this.signatureInvisible) {
                    const signature = this.getSignatureRect();
                    const sigPosMM = {bottom: 5, left: 5};

                    const inchPerMM = 0.03937007874;
                    const pointsPerMM = inchPerMM * PDF_DPI;
                    const sigHeight = signature.get('height');

                    // The preview image is rendered at PREVIEW_RESOLUTION_DPI while the
                    // PDF coordinate system uses PDF_DPI (1pt = 1px). This makes the
                    // image PREVIEW_RESOLUTION_DPI / PDF_DPI times larger (in px) than
                    // its actual size in PDF space, so we compensate for that factor.
                    const previewDpiScale = PDF_DPI / PREVIEW_RESOLUTION_DPI;

                    // scale the image the same way as the canvas was scaled and
                    // correct for the higher resolution of the preview image, so the
                    // signature ends up the same size (in px) as the real signature
                    // (all fabric coordinates are in logical/CSS pixels)
                    const scale = (logicalWidth / originalViewport.width) * previewDpiScale;

                    const offsetBottom = sigPosMM.bottom * pointsPerMM;
                    const offsetLeft = sigPosMM.left * pointsPerMM;

                    // total page size - 5mm - signature block height
                    const offsetTop = logicalHeight - offsetBottom - sigHeight * scale;

                    signature.set({
                        scaleX: scale,
                        scaleY: scale,
                        angle: 0,
                        originX: 'left',
                        originY: 'top',
                        top: offsetTop,
                        left: offsetLeft,
                        lockUniScaling: true, // lock aspect ratio when resizing
                    });

                    // Re-apply view-only locks that were set before showPage was called
                    if (this.viewOnly) {
                        signature.set({
                            selectable: false,
                            evented: false,
                            lockMovementX: true,
                            lockMovementY: true,
                        });
                        fabricCanvas.selection = false;
                    }
                } else if (!this.signatureInvisible) {
                    const signature = this.getSignatureRect();
                    // adapt signature scale to new scale
                    const scaleAdapt = this.canvasToPdfScale / oldScale;

                    signature.set({
                        scaleX: signature.get('scaleX') * scaleAdapt,
                        scaleY: signature.get('scaleY') * scaleAdapt,
                        left: signature.get('left') * scaleAdapt,
                        top: signature.get('top') * scaleAdapt,
                    });

                    signature.setCoords();
                }

                // render the page contents in the canvas
                try {
                    await page.render(render_context).promise;

                    // Scroll canvas into view at the bottom after render completes
                    const wrapper = this._('#canvas-wrapper');
                    if (wrapper) {
                        requestAnimationFrame(() => {
                            try {
                                wrapper.scrollIntoView({behavior: 'auto', block: 'end'});

                                const root = this.getRootNode?.();
                                if (root instanceof ShadowRoot) {
                                    root.host.scrollIntoView({behavior: 'auto', block: 'end'});
                                }
                            } catch {
                                wrapper.scrollTop = wrapper.scrollHeight;
                            }
                        });
                    }
                } catch (error) {
                    console.error(error.message);
                    send({
                        summary: 'Error!',
                        body: error.message,
                        type: 'danger',
                        timeout: 0,
                    });
                } finally {
                    this.isPageRenderingInProgress = false;
                }
            });
        } catch (error) {
            console.error(error.message);
            this.isPageRenderingInProgress = false;
        }
    }

    sendAcceptEvent() {
        const item = this.getSignatureRect();
        let left = item.get('left');
        let top = item.get('top');
        const angle = item.get('angle');

        // fabricjs includes the stroke in the image position
        // and we have to remove it
        const border_offset = this.border_width / 2;
        if (angle === 0) {
            left += border_offset;
            top += border_offset;
        } else if (angle === 90) {
            left -= border_offset;
            top += border_offset;
        } else if (angle === 180) {
            left -= border_offset;
            top -= border_offset;
        } else if (angle === 270) {
            left += border_offset;
            top -= border_offset;
        }

        const data = {
            currentPage: this.currentPage,
            signaturePlacementMode: this.signaturePlacementMode,
            scaleX: item.get('scaleX') / this.canvasToPdfScale,
            scaleY: item.get('scaleY') / this.canvasToPdfScale,
            width: (item.get('width') * item.get('scaleX')) / this.canvasToPdfScale,
            height: (item.get('height') * item.get('scaleY')) / this.canvasToPdfScale,
            left: left / this.canvasToPdfScale,
            top: top / this.canvasToPdfScale,
            bottom: this.currentPageOriginalHeight - top / this.canvasToPdfScale,
            angle: item.get('angle'),
        };
        const event = new CustomEvent('dbp-pdf-preview-accept', {
            detail: data,
            bubbles: true,
            composed: true,
        });
        this.dispatchEvent(event);
    }

    sendCancelEvent() {
        const event = new CustomEvent('dbp-pdf-preview-cancel', {
            detail: {},
            bubbles: true,
            composed: true,
        });
        this.dispatchEvent(event);
    }

    /**
     * Rotates the signature clock-wise in 90� steps
     */
    async rotateSignature() {
        let signature = this.getSignatureRect();
        let angle = (signature.get('angle') + 90) % 360;
        signature.rotate(angle);
        signature.setCoords();
        this.enforceCanvasBoundaries(signature);

        // update page to show rotated signature
        await this.showPage(this.currentPage);
    }

    setPositionType(value) {
        if (value === 'auto' || value === 'new-page') {
            this.isShowPlacement = false;
            this.signaturePlacementMode = value;
            this.showSignaturePlacementDescription = true;
        } else if (value === 'manual') {
            this.isShowPlacement = true;
            this.signaturePlacementMode = 'manual';
            this.showSignaturePlacementDescription = false;
        }
    }

    renderPagination() {
        const i18n = this._i18n;
        return html`
            <div class="pagination-wrapper ">
                <label >
                   <span class="pagination-desktop">${i18n.t('pdf-preview.pages')}</span> 
                    <div
                        class="nav-buttons nav-align ${classMap({
                            hidden: this.showSignaturePlacementDescription,
                        })}">
                        <button
                            class="button is-icon"
                            title="${i18n.t('pdf-preview.first-page')}"
                            aria-label="${i18n.t('pdf-preview.first-page')}"
                            @click="${async () => {
                                await this.showPage(1);
                            }}"
                            ?disabled="${this.isPageRenderingInProgress || this.currentPage === 1}">
                            <dbp-icon
                                name="angle-double-left"
                                aria-hidden="true"></dbp-icon>
                        </button>
                        <button
                            class="button is-icon"
                            title="${i18n.t('pdf-preview.previous-page')}"
                            aria-label="${i18n.t('pdf-preview.previous-page')}"
                            @click="${async () => {
                                if (this.currentPage > 1) await this.showPage(--this.currentPage);
                            }}"
                            ?disabled="${this.isPageRenderingInProgress || this.currentPage === 1}">
                            <dbp-icon
                                name="chevron-left"
                                aria-hidden="true"></dbp-icon>
                        </button>
                        <input
                            type="number"
                            min="1"
                            max="${this.totalPages}"
                            @input="${this.onPageNumberChanged}"
                            .value="${live(this.currentPage)}" />
                        <div class="page-info">
                            ${i18n.t('pdf-preview.page-count', {
                                totalPages: this.totalPages,
                            })}
                        </div>
                        <button
                            class="button is-icon"
                            title="${i18n.t('pdf-preview.next-page')}"
                            aria-label="${i18n.t('pdf-preview.next-page')}"
                            @click="${async () => {
                                if (this.currentPage < this.totalPages)
                                    await this.showPage(++this.currentPage);
                            }}"
                            ?disabled="${
                                this.isPageRenderingInProgress ||
                                this.currentPage === this.totalPages
                            }">
                            <dbp-icon
                                name="chevron-right"
                                aria-hidden="true"></dbp-icon>
                        </button>
                        <button
                            class="button is-icon"
                            title="${i18n.t('pdf-preview.last-page')}"
                            aria-label="${i18n.t('pdf-preview.last-page')}"
                            @click="${async () => {
                                await this.showPage(this.totalPages);
                            }}"
                            ?disabled="${
                                this.isPageRenderingInProgress ||
                                this.currentPage === this.totalPages
                            }">
                            <dbp-icon
                                name="angle-double-right"
                                aria-hidden="true"></dbp-icon>
                        </button>
                </label>
            </div>
            </div>
        `;
    }

    static get styles() {
        // language=css
        return css`
            ${commonStyles.getGeneralCSS()}
            ${commonStyles.getButtonCSS()}

            .hidden {
                display: none !important;
            }

            #pdf-main-container {
                padding: 0;
                max-height: 100%;
                container-type: inline-size;
                container-name: pdf-preview;
            }

            #pdf-meta input[type='number'] {
                max-width: 50px;
            }

            #page-loader {
                display: flex;
                align-items: center;
                justify-content: center;
            }

            #canvas-wrapper {
                position: relative;
            }

            #canvas-wrapper canvas {
                position: absolute;
                top: 0;
                left: 0;
                border: var(--dbp-border);
            }

            .preview-unavailable {
                position: absolute;
                top: 0;
                left: 0;
                display: flex;
                align-items: center;
                justify-content: center;
                border: var(--dbp-border);
                text-align: center;
            }

            #canvas-wrapper.no-preview canvas {
                visibility: hidden;
            }

            .button {
                width: max-content;
            }
            .buttons {
                display: flex;
                flex-direction: column;
                flex-wrap: wrap;
                gap: 0.75rem;
                container-type: inline-size;
                container-name: action-container;
                height: 100%;
            }

            .positioning-type {
                min-width: 0;
                margin: 0;
                padding: 0;
                border: 0;
            }

            .positioning-type legend {
                padding: 0;
                margin-bottom: 0.5em;
            }

            .positioning-type-options {
                display: flex;
                flex-direction: column;
                gap: 0.2em;
            }

            .positioning-type-options,
            .nav-buttons {
                padding-left: 0.75rem;
            }

            .positioning-type-options label {
                display: flex;
                align-items: center;
                gap: 0.5em;
                cursor: pointer;
            }

            .positioning-type-options input {
                margin: 0;
                flex-shrink: 0;
                accent-color: var(--dbp-primary);
            }

            .nav-buttons {
                display: flex;
                justify-content: flex-start;
                flex-grow: 1;
                flex-wrap: nowrap;
                padding-bottom: 5px;
            }

            .signature-description,
            .signature-description p {
                margin: 0;
                padding: 0;
            }

            .footer-btn {
                display: flex;
                justify-content: space-between;
                gap: 10px;
            }

            .footer-btn .button {
                min-width: 0;
                max-width: 100%;
                white-space: normal;
            }

            .buttons .page-info {
                align-self: center;
                white-space: nowrap;
            }

            .nav-buttons > * {
                margin: 2px;
            }

            input[type='number'] {
                border: var(--dbp-border);
                color: var(--dbp-content);
                background-color: var(--dbp-background);
                padding: 0 0.3em;
            }

            #pdf-meta {
                grid-area: 1 / 2;
                display: flex;
                flex-direction: column;
                container: pdf-meta / inline-size;
            }

            #pdf-meta,
            #column-wrapper {
                min-width: 0;
            }

            .pdf-container {
                display: grid;
                grid-template-columns: 3fr 2fr;
                padding-right: 30px;
                gap: 50px;
                padding-bottom: 7px;
            }

            /* In view-only mode the meta column is hidden, so let the canvas
               span the full width. */
            .pdf-container.view-only {
                grid-template-columns: 1fr;
            }

            /* Stack the footer actions before their combined widths overflow. */
            @container pdf-meta (max-width: 300px) {
                .footer-btn {
                    flex-direction: column;
                    align-items: stretch;
                }
            }

            .error-message {
                text-align: center;
                border: 1px solid black;
                border-top: 0px;
                padding: 15px;
            }

            #canvas-wrapper canvas#fabric-canvas,
            #canvas-wrapper canvas.upper-canvas {
                border: unset;
            }

            dbp-mini-spinner {
                margin: auto;
                display: block;
                width: 17px;
            }

            .pdf-title {
                padding-bottom: 10px;
            }
            .h3-bold {
                font-weight: bold;
                word-break: break-all;
            }

            .pagination-mobile {
                display: none;
                width: 100%;
            }
            .pagination-desktop {
                display: block;
                width: 100%;
            }

            @container pdf-preview (max-width: 650px) {
                #pdf-meta {
                    position: sticky;
                    top: 0;
                    width: 100%;
                    z-index: 1000;
                    background-color: white;
                    gap: 0;
                }

                .nav-align > * {
                    padding: 0px;
                    width: var(--dbp-button-size, 40px);
                    height: var(--dbp-button-size, 40px);
                    display: flex;
                    justify-content: center;
                    align-items: center;
                }

                .pdf-container {
                    display: flex;
                    flex-direction: column;
                    padding-right: 8px;
                }

                .action-container {
                    padding-bottom: 5px;
                    display: flex;
                    flex-direction: column;
                    justify-content: space-between;
                }
                .positioning-type {
                    flex: 1;
                }

                .footer-btn {
                    height: max-content;
                    flex: 1;
                }

                .pagination-wrapper {
                }

                .pagination-mobile {
                    display: block;
                }
                .pagination-desktop {
                    display: none;
                }
            }
        `;
    }

    render() {
        const i18n = this._i18n;

        return html`
            <div id="pdf-main-container" class="${classMap({hidden: !this.isShowPage})}">
                <dbp-mini-spinner
                    class="${classMap({
                        hidden: this.isPageLoaded || this.showErrorMessage,
                    })}"></dbp-mini-spinner>
                <div
                    class="error-message ${classMap({
                        hidden: !this.showErrorMessage || this.isPageLoaded,
                    })}">
                    ${i18n.t('pdf-preview.error-message')}
                </div>
                <div
                    class="${classMap({
                        hidden: !this.isPageLoaded,
                        'view-only': this.viewOnly,
                    })} pdf-container">
                    <div id="pdf-meta" class="${classMap({hidden: this.viewOnly})}">
                        <div class="pdf-title">
                            <div class="filename">
                                <h3>
                                    <span class="h3-bold">
                                        ${this.previewEntry?.file?.name ?? ''}
                                    </span>
                                    (${humanFileSize(this.previewEntry?.file?.size ?? 0, false)})
                                </h3>
                            </div>
                        </div>
                        <div
                            class="action-container buttons ${classMap({
                                hidden: !this.isPageLoaded,
                            })}">
                            <fieldset class="positioning-type">
                                <legend>${i18n.t('positioning-type-label')}</legend>
                                <div class="positioning-type-options">
                                    ${[
                                        ['manual', i18n.t('positioning-manual')],
                                        ['new-page', i18n.t('positioning-new-page')],
                                    ].map(
                                        ([value, label]) => html`
                                            <label>
                                                <input
                                                    type="radio"
                                                    name="positioning-type"
                                                    value="${value}"
                                                    .checked="${live(
                                                        this.signaturePlacementMode === value,
                                                    )}"
                                                    @change="${() => {
                                                        this.setPositionType(value);
                                                    }}" />
                                                ${label}
                                            </label>
                                        `,
                                    )}
                                </div>
                            </fieldset>
                            <button
                                class="button ${classMap({
                                    hidden: this.signaturePlacementMode === 'new-page',
                                })}"
                                id="rotate-signature-button"
                                title="${i18n.t('pdf-preview.rotate-signature')}"
                                @click="${() => {
                                    void this.rotateSignature();
                                }}"
                                ?disabled="${
                                    this.isPageRenderingInProgress || !this.isShowPlacement
                                }">
                                <dbp-icon name="spinner-arrow" aria-hidden="true"></dbp-icon>
                                ${i18n.t('pdf-preview.rotate')}
                            </button>
                            <div
                                class="pagination-desktop ${classMap({
                                    hidden: this.showSignaturePlacementDescription,
                                })}">
                                ${this.renderPagination()}
                            </div>
                            <div
                                class="signature-description ${classMap({
                                    hidden:
                                        !this.showSignaturePlacementDescription &&
                                        (this.signaturePlacementMode !== 'manual' ||
                                            this.signatureInvisible),
                                })}">
                                <p>
                                    ${
                                        this.signaturePlacementMode === 'manual'
                                            ? i18n.t('pdf-preview.manual-positioning-hint')
                                            : this.signaturePlacementMode === 'new-page'
                                              ? i18n.t('pdf-preview.signature-description-new-page')
                                              : i18n.t('pdf-preview.signature-description')
                                    }
                                </p>
                            </div>
                            ${
                                this.hideFooterButtons
                                    ? ''
                                    : html`
                                          <div class="footer-btn">
                                              <button
                                                  class="button is-cancel"
                                                  id="cancel-signature-button"
                                                  @click="${() => {
                                                      this.sendCancelEvent();
                                                  }}"
                                                  title="${i18n.t('button-close-text')}">
                                                  <dbp-icon
                                                      name="close"
                                                      aria-hidden="true"></dbp-icon>
                                                  ${i18n.t('button-cancel-text')}
                                              </button>
                                              <button
                                                  class="button is-primary"
                                                  id="save-signature-button"
                                                  @click="${() => {
                                                      this.sendAcceptEvent();
                                                  }}">
                                                  <dbp-icon
                                                      name="save"
                                                      aria-hidden="true"></dbp-icon>
                                                  ${i18n.t('pdf-preview.save')}
                                              </button>
                                          </div>
                                      `
                            }
                        </div>
                        <div class="pagination-mobile">${this.renderPagination()}</div>
                    </div>
                    <div id="column-wrapper">
                        <div
                            id="canvas-wrapper"
                            class="${classMap({
                                hidden: this.isPageRenderingInProgress,
                                'no-preview': this.showSignaturePlacementDescription,
                            })}">
                            <canvas id="pdf-canvas"></canvas>
                            <canvas
                                id="fabric-canvas"
                                class="${classMap({hidden: !this.isShowPlacement})}"></canvas>
                            <div
                                class="preview-unavailable ${classMap({
                                    hidden: !this.showSignaturePlacementDescription,
                                })}"
                                style="width: ${this.canvas?.style.width || '100%'};
                                    height: ${this.canvas?.style.height || '300px'};">
                                ${i18n.t('pdf-preview.no-preview-available')}
                            </div>
                        </div>
                    </div>
                    <div class="${classMap({hidden: !this.isPageRenderingInProgress})}">
                        <dbp-mini-spinner id="page-loader"></dbp-mini-spinner>
                    </div>
                </div>
            </div>
        `;
    }
}
