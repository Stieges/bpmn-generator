/**
 * `moddle.fromXML` for bpmn-moddle and dmn-moddle, with the reader's id table as an idMap. The
 * reader of moddle-xml keeps the ids it has seen in a plain object: it takes the first element
 * with the id "constructor" for a duplicate and drops it. The table is a field of the parse context,
 * which the reader hands to the root handler before it reads the first element.
 */

import { idMap } from './id-map.js';

/**
 * @param {object} moddle - a BpmnModdle or DmnModdle instance
 * @param {string} xml
 * @returns {Promise<{ rootElement: object, elementsById: object, references: object[], warnings: object[] }>}
 */
export function readWithModdle(moddle, xml) {
  return moddle.fromXML(xml, {
    handler(typeName) {
      const root = Object.getPrototypeOf(this).handler.call(this, typeName);
      let context;
      Object.defineProperty(root, 'context', {
        get: () => context,
        set: (given) => { context = given; if (context) context.elementsById = idMap(context.elementsById); },
      });
      return root;
    },
  });
}
