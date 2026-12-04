import mongoose, { Types } from 'mongoose';

import type { OverwriteFunction } from './overwrite-function';
import { keepOriginal } from './overwrite-function';

export type ConvertMap = {
  [collectionName: string]: {
    [propertyName: string]: OverwriteFunction;
  };
};

/**
 * Special conversion functions for problematic fields
 * Add entries here for fields that require custom handling during import
 */
const SPECIAL_CONVERT_FUNCTIONS: Record<
  string,
  Record<string, OverwriteFunction>
> = {
  activities: {
    snapshot: (value: unknown) => value, // Skip SubdocumentPath casting to avoid Mongoose errors
  },
  // Add more collections and fields as needed:
  // otherCollection: {
  //   problematicField: (value: unknown) => customProcessing(value),
  // },
};

/**
 * ObjectId fields other than `_id` of collections that have no Mongoose model. The
 * archive stores ObjectIds as hex strings; keepOriginal casts `_id` back by itself, but
 * without a schema it cannot tell which other strings were ObjectIds.
 */
const SCHEMALESS_OBJECT_ID_FIELDS: Readonly<Record<string, readonly string[]>> =
  {
    pagelinks: ['fromPage', 'toPage'],
  };

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

const toObjectId: OverwriteFunction = (value) =>
  typeof value === 'string' && OBJECT_ID_HEX.test(value)
    ? new Types.ObjectId(value)
    : value;

/**
 * Get special conversion function for a specific collection.field combination
 */
const getSpecialConvertFunction = (
  collectionName: string,
  propertyName: string,
): OverwriteFunction | null => {
  return SPECIAL_CONVERT_FUNCTIONS[collectionName]?.[propertyName] ?? null;
};

/**
 * Initialize convert map. set keepOriginal as default
 */
export const constructConvertMap = (): ConvertMap => {
  const convertMap: ConvertMap = {};

  mongoose.modelNames().forEach((modelName) => {
    const model = mongoose.model(modelName);

    if (model.collection == null) {
      return;
    }

    const collectionName = model.collection.name;

    convertMap[collectionName] = {};

    for (const key of Object.keys(model.schema.paths)) {
      const specialHandler = getSpecialConvertFunction(collectionName, key);
      convertMap[collectionName][key] = specialHandler ?? keepOriginal;
    }
  });

  for (const [collectionName, fields] of Object.entries(
    SCHEMALESS_OBJECT_ID_FIELDS,
  )) {
    convertMap[collectionName] = Object.fromEntries(
      fields.map((field) => [field, toObjectId]),
    );
  }

  return convertMap;
};
