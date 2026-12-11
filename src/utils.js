import {AnnotationFactory} from '@digital-blueprint/annotpdf/_bundles/pdfAnnotate.js';
import {html} from 'lit';
import {createInstance} from './i18n.js';
//import {humanFileSize} from "@dbp-toolkit/common/i18next";

/**
 * Finds an object in a JSON result by identifier
 *
 * @param identifier
 * @param results
 * @param identifierAttribute
 */
export const findObjectInApiResults = (identifier, results, identifierAttribute = '@id') => {
    const members = results['hydra:member'];

    if (members === undefined) {
        return;
    }

    for (const object of members) {
        if (object[identifierAttribute] === identifier) {
            return object;
        }
    }
};

export const convertDataURIToBinary = (dataURI) => {
    const BASE64_MARKER = ';base64,';
    const base64Index = dataURI.indexOf(BASE64_MARKER) + BASE64_MARKER.length;
    const base64 = dataURI.substring(base64Index);
    const raw = window.atob(base64);
    const rawLength = raw.length;
    let array = new Uint8Array(rawLength);

    for (let i = 0; i < rawLength; i++) {
        array[i] = raw.charCodeAt(i);
    }

    return array;
};

export const getDataURIContentType = (dataURI) => {
    const BASE64_MARKER = ';base64,';
    const base64Index = dataURI.indexOf(BASE64_MARKER);

    return dataURI.substring(5, base64Index);
};

export const fabricjs2pdfasPosition = (data) => {
    let angle = -(data.angle - 360) % 360;
    let bottom = data.bottom;
    let left = data.left;

    if (data.angle === 90) {
        bottom += data.height;
        left -= data.height;
    } else if (data.angle === 180) {
        bottom += data.height * 2;
    } else if (data.angle === 270) {
        bottom += data.height;
        left += data.height;
    }

    return {
        y: bottom,
        x: left,
        rotation: angle,
        width: data.width, // only width, no "height" allowed in PDF-AS
        page: data.currentPage,
    };
};

/**
 * Returns the PDF-AS position parameters for a queued signature entry.
 * "auto" returns no parameters, so the PDF-AS profile default is used.
 *
 * @param {string} placementMode - 'auto', 'manual' or 'new-page'
 * @param {object} [signaturePlacement] - the placement data from the PDF preview (manual mode only)
 * @returns {object}
 */
export const getSignaturePositionParams = (placementMode, signaturePlacement) => {
    if (placementMode === 'manual' && signaturePlacement !== undefined) {
        return fabricjs2pdfasPosition(signaturePlacement);
    }
    if (placementMode === 'new-page') {
        return {page: 'new'};
    }
    return {};
};

/**
 * The inverse of fabricjs2pdfasPosition(): converts a PDF-AS position (as passed to the
 * signing API) into the placement data used by the PDF preview (PDF units, origin top-left).
 *
 * @param {object} position
 * @param {number} position.x - left edge in pt, origin bottom-left
 * @param {number} position.y - top edge in pt, origin bottom-left
 * @param {number} [position.rotation] - counter-clockwise in degrees, multiples of 90
 * @param {number} [position.width] - width of the signature block in pt
 * @param {number} [position.page] - 1-based page number
 * @param {number} pageHeight - height of the target page in pt
 * @param {number} defaultWidth - block width in pt, used if position.width is not set
 * @param {number} aspectRatio - block height divided by block width
 * @returns {{currentPage: number, left: number, top: number, bottom: number, width: number, height: number, angle: number}}
 */
export const pdfasPosition2fabricjs = (position, pageHeight, defaultWidth, aspectRatio) => {
    const rotation = Number(position.rotation ?? 0);
    const angle = (((360 - rotation) % 360) + 360) % 360;
    const width = position.width !== undefined ? Number(position.width) : defaultWidth;
    const height = width * aspectRatio;
    let bottom = Number(position.y);
    let left = Number(position.x);

    if (angle === 90) {
        bottom -= height;
        left += height;
    } else if (angle === 180) {
        bottom -= height * 2;
    } else if (angle === 270) {
        bottom -= height;
        left -= height;
    }

    return {
        currentPage: Number(position.page ?? 1),
        left: left,
        top: pageHeight - bottom,
        bottom: bottom,
        width: width,
        height: height,
        angle: angle,
    };
};

/**
 * Returns the content of the file
 *
 * @param {File} file The file to read
 * @returns {Promise<string>} The content
 */
export const readBinaryFileContent = async (file) => {
    return new Promise((resolve, reject) => {
        let reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result === 'string') {
                resolve(reader.result);
            } else {
                reject(new Error('Failed to read file as binary string'));
            }
        };
        reader.onerror = () => {
            reject(reader.error ?? new Error('Failed to read file'));
        };
        reader.readAsBinaryString(file);
    });
};

/**
 * Returns the content of the file as array buffer
 *
 * @param {File} file The file to read
 * @returns {Promise<ArrayBuffer>} The content
 */
export const readArrayBufferFileContent = async (file) => {
    return new Promise((resolve, reject) => {
        let reader = new FileReader();
        reader.onload = () => {
            if (reader.result instanceof ArrayBuffer) {
                resolve(reader.result);
            } else {
                reject(new Error('Failed to read file as array buffer'));
            }
        };
        reader.onerror = () => {
            reject(reader.error ?? new Error('Failed to read file'));
        };
        reader.readAsArrayBuffer(file);
    });
};

/**
 * Given a PDF file returns the amount of signatures found in it.
 *
 * Note that this uses an heuristic, so the result can be wrong
 * (improvements welcome).
 *
 * @param {File} file The PDF file object
 * @returns {Promise<number>} The amount of signatures found
 */
export const getPDFSignatureCount = async (file) => {
    const sigRegex = new RegExp(
        '(/Type\\s*/Sig|/Filter\\s*/Adobe.PPKLite)[\\s\\S]*?/SubFilter\\s*(/ETSI\\.CAdES\\.detached|/adbe\\.pkcs7\\.detached)',
        'g',
    );
    const content = await readBinaryFileContent(file);
    let matches = 0;
    while (sigRegex.exec(content) !== null) {
        matches++;
    }
    return matches;
};

/**
 * Returns a File from an AnnotationFactory
 *
 * @param annotationFactory
 * @param file
 * @returns {File} file given as parameter, but with annotations
 */
export const writeAnnotationFactoryToFile = (annotationFactory, file) => {
    const blob = annotationFactory.write();

    return new File([blob], file.name, {type: file.type});
};

/**
 * Creates an AnnotationFactory from a File
 *
 * @param file
 * @returns {AnnotationFactory} from given file
 */
export const getAnnotationFactoryFromFile = async (file) => {
    const data = await readArrayBufferFileContent(file);

    return new AnnotationFactory(data);
};

/**
 * Adds a key/value annotation to a AnnotationFactory and returns the AnnotationFactory
 *
 * @param annotationFactory
 * @param personName
 * @param annotationType
 * @param annotationTypeName
 * @param value
 * @returns {AnnotationFactory} prepared to annotate
 */
export const addKeyValuePdfAnnotationsToAnnotationFactory = (
    annotationFactory,
    personName,
    annotationType,
    annotationTypeName,
    value,
) => {
    annotationType = annotationType.trim();
    annotationTypeName = annotationTypeName.trim();
    value = value.trim();

    // don't annotate if key or value are empty
    if (annotationType === '' || value === '') {
        return annotationFactory;
    }

    // add human-readable annotation
    let hostname = window.location.hostname;
    let author = personName + ' via  "' + hostname + '"';
    let content = annotationTypeName + ': ' + value;
    annotationFactory = addPdfAnnotationToAnnotationFactory(annotationFactory, author, content);

    // add machine-readable annotation
    author =
        'Maschinell aufgebracht, bitte nicht entfernen / Applied automatically, please do not remove';
    content = 'dbp_annotation_' + annotationType + '=' + value;
    annotationFactory = addPdfAnnotationToAnnotationFactory(annotationFactory, author, content);

    return annotationFactory;
};

export const addPdfAnnotationToAnnotationFactory = (annotationFactory, author, content) => {
    author = author.trim();
    content = content.trim();

    // don't annotate if author of content are empty
    if (author === '' || content === '') {
        return annotationFactory;
    }

    const page = 0;
    const rect = [0, 0, 0, 0];

    // annotationFactory.checkRect(4, rect);

    // Create single free text annotation with print flag and 0 font size
    let annotation = Object.assign(
        annotationFactory.createBaseAnnotation(page, rect, content, author),
        {
            annotation_flag: 4, // enable print to be PDF/A conform
            color: {r: 1, g: 1, b: 1}, // white to (maybe) hide it better
            opacity: 0.001, // we can't set to 0 because of "if (opacity) {"
            defaultAppearance: '/Invalid_font 0 Tf', // font size 0 to (maybe) hide it better
        },
    );
    annotation.type = '/FreeText';
    annotationFactory.annotations.push(annotation);

    return annotationFactory;
};

/**
 * @typedef {object} AnnotationType
 * @property {Record<string, string>} name
 * @property {string} placeholderTextId
 */

export const ANNOTATION_TYPE_IDS = Object.freeze({
    REFERENCE_NUMBER: 'bbe3a371',
    INTENDED_USE: '85a4eb4c',
    INVOICE_NUMBER: '3c8da7b4',
    COMMENT: '584e079f', // TODO how were the other values generated? For this sha256sum was used
});

/**
 * Returns all annotation types.
 *
 * @returns {Record<string, AnnotationType>}
 */
export const getAnnotationTypes = () => {
    // for i18next-cli
    let i18n = createInstance();
    i18n.t('annotation-view.reference-number-placeholder');
    i18n.t('annotation-view.intended-use-placeholder');
    i18n.t('annotation-view.invoice-number-placeholder');
    i18n.t('annotation-view.comment-placeholder');

    const types = {
        [ANNOTATION_TYPE_IDS.REFERENCE_NUMBER]: {
            name: {
                de: 'Geschäftszahl',
                en: 'Reference number',
            },
            placeholderTextId: 'annotation-view.reference-number-placeholder',
        },
        [ANNOTATION_TYPE_IDS.INTENDED_USE]: {
            name: {
                de: 'Verwendungszweck',
                en: 'Intended use',
            },
            placeholderTextId: 'annotation-view.intended-use-placeholder',
        },
        [ANNOTATION_TYPE_IDS.INVOICE_NUMBER]: {
            name: {
                de: 'Innenauftragsnummer',
                en: 'Invoice number',
            },
            placeholderTextId: 'annotation-view.invoice-number-placeholder',
        },
        [ANNOTATION_TYPE_IDS.COMMENT]: {
            name: {
                de: 'Anmerkungen',
                en: 'Comment',
            },
            placeholderTextId: 'annotation-view.comment-placeholder',
        },
    };

    return types;
};

/**
 * Returns one annotation type by key.
 *
 * @param {string} key
 * @returns {AnnotationType}
 */
export const getAnnotationType = (key) => {
    const annotationTypes = getAnnotationTypes();
    if (!Object.hasOwn(annotationTypes, key)) {
        throw new Error(`Unknown annotation type: ${key}`);
    }
    return annotationTypes[key];
};

/**
 * Returns the html for the annotation type select
 *
 * @param selectedKey
 * @param lang
 * @returns {Array} Array of html templates
 */
export const getAnnotationTypeSelectOptionsHtml = (selectedKey, lang) => {
    const annotationTypes = getAnnotationTypes();
    const keys = Object.keys(annotationTypes);
    let results = [];

    keys.forEach((key) => {
        const name = annotationTypes[key].name[lang];
        results.push(html`
            <option value="${key}" .selected=${selectedKey === key}>${name}</option>
        `);
    });

    return results;
};

/**
 * @param {string} fileName
 * @returns {string}
 */
export function generateSignedFileName(fileName) {
    const parts = fileName.split('.');

    let name, ext;

    if (parts.length < 2) {
        name = parts[0] ?? '';
        ext = '';
    } else {
        ext = parts.at(-1);
        name = parts.at(-2) ?? '';
    }

    const prevName = parts.length >= 2 ? parts.slice(0, -2) : [];

    if (name.endsWith('-sig')) {
        return fileName;
    }

    let prefix = '';
    if (prevName.length > 0) {
        prefix = prevName.join('.') + '.';
    }

    if (ext) {
        ext = '.' + ext;
    }

    return prefix + name + '-sig' + ext;
}
