import React from 'react';
import ReactHtmlParser from 'react-html-parser';
import { intersection, orderBy } from 'lodash';
import * as locale from 'locale-codes';

export const transformForm = (forms) => {
  const questions = forms?.question_group
    .map((x) => {
      return x.question;
    })
    .flatMap((x) => x)
    .map((x) => {
      if (x.type === 'option' || x.type === 'multiple_option') {
        const options = x.option.map((o) => ({
          ...o,
          value: o?.value || o?.name,
          label: o?.label || o?.name,
        }));
        return {
          ...x,
          option: orderBy(options, 'order'),
        };
      }
      return x;
    });

  const transformed = questions.map((x) => {
    if (x?.dependency) {
      const dependencyRule = x?.dependency_rule || 'AND';

      // Keep original dependency list untouched. Merging ancestor dependencies
      // here loses each ancestor's own dependency_rule (e.g. an OR ancestor
      // gets flattened alongside the child's AND rule, which forces the child
      // to require every ancestor branch). Runtime evaluation in
      // `isDependencySatisfied` already walks ancestors recursively using
      // allQuestions and respects each question's own dependency_rule.
      return {
        ...x,
        dependency_rule: dependencyRule,
        dependency: x.dependency,
      };
    }
    return x;
  });

  const languages = forms?.languages?.map((x) => ({
    label: locale.getByTag(x).name,
    value: x,
  })) || [{ label: 'English', value: 'en' }];

  return {
    ...forms,
    languages: languages,
    question_group: orderBy(forms?.question_group, 'order')?.map((qg) => {
      let repeat = {};
      let repeats = {};
      // handle not leading_question
      if (qg?.repeatable && !qg?.leading_question) {
        repeat = { repeat: 1 };
        repeats = { repeats: [0] };
      }
      // handle leading_question
      if (qg?.repeatable && qg?.leading_question) {
        repeat = { repeat: 0 };
        repeats = { repeats: [] };
      }
      return {
        ...qg,
        ...repeat,
        ...repeats,
        question: orderBy(qg.question, 'order')?.map((q) => {
          return {
            ...transformed.find((t) => t.id === q.id),
            group_leading_question: qg?.leading_question || null, // handle leading question
          };
        }),
      };
    }),
  };
};

const translateObject = (obj, name, lang, parse = false) => {
  const html =
    obj?.translations?.find((x) => x.language === lang)?.[name] ||
    obj?.[name] ||
    '';
  if (html.length > 0 && parse) {
    return <div>{ReactHtmlParser(html)}</div>;
  }
  return html;
};

export const translateForm = (forms, lang) => {
  forms = {
    ...forms,
    name: translateObject(forms, 'name', lang),
    description: translateObject(forms, 'description', lang),
    question_group: forms.question_group.map((qg) => ({
      ...qg,
      name: translateObject(qg, 'name', lang),
      label: translateObject(qg, 'label', lang),
      description: translateObject(qg, 'description', lang, true),
      repeatText: translateObject(qg, 'repeatText', lang),
      question: qg.question.map((q) => {
        q = {
          ...q,
          name: translateObject(q, 'name', lang, true),
          label: translateObject(q, 'label', lang),
          tooltip: {
            ...q.tooltip,
            text: translateObject(q.tooltip, 'text', lang, true),
          },
        };
        if (q?.extra?.length) {
          q = {
            ...q,
            extra: q.extra.map((ex) => ({
              ...ex,
              content: translateObject(ex, 'content', lang, true),
            })),
          };
        }
        if (q?.allowOtherText) {
          q = {
            ...q,
            allowOtherText: translateObject(q, 'allowOtherText', lang),
          };
        }
        if (q.type === 'option' || q.type === 'multiple_option') {
          return {
            ...q,
            option: q.option.map((o) => ({
              ...o,
              value: o?.value || o?.name,
              label: o?.label
                ? translateObject(o, 'label', lang)
                : translateObject(o, 'name', lang),
            })),
          };
        }
        return q;
      }),
    })),
  };
  return forms;
};

export const modifyRuleMessage = (r, uiText) => {
  if (!isNaN(r?.max) || !isNaN(r?.min)) {
    if (!isNaN(r?.max) && !isNaN(r?.min)) {
      return {
        ...r,
        message: `${uiText.errorMinMax} ${r.min} - ${r.max}`,
      };
    }
    if (!isNaN(r?.max)) {
      return {
        ...r,
        message: `${uiText.errorMax} ${r.max}`,
      };
    }
    if (!isNaN(r?.min)) {
      return {
        ...r,
        message: `${uiText.errorMin} ${r.min}`,
      };
    }
  }
  return r;
};

export const mapRules = ({ rule, type, required }) => {
  if (type === 'number') {
    return [
      {
        ...rule,
        type: 'number',
      },
    ];
  }
  if (type === 'attachment') {
    return [
      {
        validator: (_, value) => {
          if (
            (value &&
              (typeof value === 'object' || typeof value === 'string')) ||
            !required
          ) {
            return Promise.resolve();
          }
          return Promise.reject(new Error('This is not a valid file'));
        },
      },
    ];
  }
  return [{}];
};

export const validateDependency = (dependency, value) => {
  if (dependency?.options) {
    if (typeof value === 'string') {
      value = [value];
    }
    return intersection(dependency.options, value)?.length > 0;
  }
  let valid = false;
  // Presence check, not truthiness: `min: 0` / `max: 0` are falsy, so
  // `if (dependency.min)` silently dropped a zero threshold and the clause
  // never applied, hiding a dependent question the backend still treats as
  // required (it keys on presence: `"min" not in dep`). See issue #196.
  if (typeof dependency?.min !== 'undefined') {
    valid = value >= dependency.min;
  }
  if (typeof dependency?.max !== 'undefined') {
    valid = value <= dependency.max;
  }
  if (dependency?.equal) {
    valid = value === dependency.equal;
  }
  if (dependency?.notEqual) {
    valid = value !== dependency.notEqual && !!value;
  }
  return valid;
};

/**
 * Evaluates whether dependencies are satisfied based on dependency_rule
 * @param {Object} question - Question object with dependency and dependency_rule
 * @param {Object} answers - Current form values/answers (key: questionId, value: answer)
 * @param {Array} allQuestions - All questions in the form (for recursive ancestor checks)
 * @returns {boolean} - True if dependencies are satisfied, false otherwise
 */
export const isDependencySatisfied = (
  question,
  answers,
  allQuestions = [],
  show_repeat_in_question_level = false,
  isDisableFieldByDependency = false
) => {
  const rule = (question?.dependency_rule || 'AND').toUpperCase();
  const deps = question?.dependency || [];

  // No dependencies means always satisfied
  if (!deps.length) {
    return true;
  }

  // For AND rule: check each dependency recursively with ancestors
  // ALL dependencies (with their ancestors) must be fully satisfied
  if (rule === 'AND' && deps.length > 0) {
    const result = deps.map((dep) =>
      isDependencyWithAncestorsSatisfied(dep, answers, allQuestions)
    );
    // handle show repeat in question level
    return show_repeat_in_question_level && !isDisableFieldByDependency
      ? result.some((x) => x === true)
      : result.every((x) => x === true);
  }

  // For OR rule: check each dependency recursively with ancestors
  // At least ONE dependency (with its ancestors) must be fully satisfied
  if (rule === 'OR') {
    const result = deps.some((dep) =>
      isDependencyWithAncestorsSatisfied(dep, answers, allQuestions)
    );
    return result;
  }

  // Fallback (shouldn't reach here)
  return true;
};

/**
 * Helper to recursively check if a dependency and all its ancestors are satisfied
 * @param {Object} dep - Dependency to check
 * @param {Object} answers - Current form values
 * @param {Object} allQuestions - All questions (for looking up ancestors)
 * @returns {boolean}
 */
const isDependencyWithAncestorsSatisfied = (dep, answers, allQuestions) => {
  // First check if this dependency itself is satisfied
  const answer = answers[String(dep.id)];
  const depSatisfied = validateDependency(dep, answer);

  if (!depSatisfied) {
    return false;
  }

  // For repeatable groups, dep.id might have a suffix like "123-0" or "92-Bali"
  // Strip the suffix to find the original question
  const depIdStr = String(dep.id);
  const baseDepId = depIdStr.includes('-')
    ? parseInt(depIdStr.split('-')[0])
    : dep.id;

  // Find the question this dependency refers to (using base ID)
  const question = allQuestions?.find((q) => q.id === baseDepId);
  if (!question || !question.dependency) {
    // No ancestors, this dependency is satisfied
    return true;
  }

  // Recursively check ancestors with their dependency_rule
  const ancestorRule = (question.dependency_rule || 'AND').toUpperCase();
  if (ancestorRule === 'OR') {
    // At least one ancestor must be satisfied (recursively)
    const result = question.dependency.some((ancestorDep) =>
      isDependencyWithAncestorsSatisfied(ancestorDep, answers, allQuestions)
    );
    return result;
  }
  // All ancestors must be satisfied (recursively)
  const result = question.dependency.every((ancestorDep) =>
    isDependencyWithAncestorsSatisfied(ancestorDep, answers, allQuestions)
  );
  return result;
};

export const modifyDependency = (
  { show_repeat_in_question_level, question },
  { repeats, dependency },
  repeat
) => {
  const questions = question.map((q) => q.id);
  // handle show repeat in question level
  if (show_repeat_in_question_level) {
    const modified = repeats.map((r) => {
      return dependency.map((d) => {
        if (questions.includes(d.id) && r) {
          return { ...d, id: `${d.id}-${r}` };
        }
        return d;
      });
    });
    return modified.flatMap((x) => x);
  }
  return dependency.map((d) => {
    if (questions.includes(d.id) && repeat) {
      return { ...d, id: `${d.id}-${repeat}` };
    }
    return d;
  });
};

export const todayDate = () => {
  const monthNames = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const date = new Date();
  return `${
    monthNames[date.getMonth()]
  } ${date.getDate()}, ${date.getFullYear()}`;
};

export const detectMobile = () => {
  /* Use references from https://stackoverflow.com/a/11381730 */
  const toMatch = [
    /Android/i,
    /webOS/i,
    /iPhone/i,
    /iPad/i,
    /iPod/i,
    /BlackBerry/i,
    /Windows Phone/i,
  ];
  const mobileBrowser = toMatch.some((toMatchItem) => {
    return navigator.userAgent.match(toMatchItem);
  });
  return (
    window.matchMedia('only screen and (max-width: 1064px)').matches ||
    mobileBrowser
  );
};

export const generateDataPointName = (dataPointNameValues) => {
  const dpName = dataPointNameValues
    .filter((d) => d.type !== 'geo' && (d.value || d.value === 0))
    .map((x) => x.value)
    .join(' - ');
  const dpGeo = dataPointNameValues.find((d) => d.type === 'geo')?.value;
  return { dpName, dpGeo };
};

// Resolve prefilled default answers for option / multiple_option questions.
// `pre` maps a source question name -> { [sourceAnswer]: defaultValue }.
// Returns { matched, values }:
//   - matched: true only when EVERY entry in `pre` resolved to a value.
//   - values: de-duplicated, flattened list of resolved default values.
// An empty or absent `pre` returns { matched: false, values: [] }. This guards
// against the vacuous `0 === 0` match (empty `{}` is truthy) that previously
// fired form.setFieldsValue on every render -> "Maximum update depth exceeded".
export const resolvePrefillDefaultValues = (
  pre,
  allQuestions = [],
  allValues = {}
) => {
  if (!pre || !Object.keys(pre).length) {
    return { matched: false, values: [] };
  }
  const preItems = Object.keys(pre)
    .map((qn) => {
      const fq = allQuestions.find((q) => q?.name === qn);
      const answer = allValues?.[fq?.id];
      return pre?.[qn]?.[answer] || null;
    })
    .filter((v) => v);
  const values = [...Array.from(new Set(preItems.flat()))];
  return { matched: preItems.length === Object.keys(pre).length, values };
};

export const filterFormValues = (values, formValue) => {
  const questionsWithType = formValue?.question_group?.flatMap((qg) =>
    qg?.question
      ?.filter((q) => !q?.displayOnly)
      ?.map((q) => ({ id: q.id, type: q.type }))
  );
  const excludeIDs = formValue?.question_group
    ?.flatMap((qg) => qg?.question)
    ?.filter((q) => q?.displayOnly)
    ?.map((q) => `${q?.id}`);
  const resValues = Object.keys(values)
    .filter((k) => !excludeIDs?.includes(k))
    .map((k) => {
      const qtype = questionsWithType.find((q) => q.id === parseInt(k))?.type;
      let val = values[k];
      // check array
      if (val && Array.isArray(val)) {
        const check = val.filter(
          (y) => typeof y !== 'undefined' && (y || isNaN(y))
        );
        val = check.length ? check : null;
      }
      // check object
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        // lat - lng
        if (!val?.lat && !val?.lng && qtype === 'geo') {
          delete val?.lat;
          delete val?.lng;
          val = null;
        }
      }
      return {
        id: k.toString(),
        value: val,
      };
    })
    .filter((x) => !x.id.includes('other-option'))
    .reduce((curr, next) => ({ ...curr, [next.id]: next.value }), {});
  return resValues;
};

export const isHexColorCode = (input) => {
  // Regular expression to match a valid hexadecimal color code
  const hexColorRegex = /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/;
  return hexColorRegex.test(input);
};

export const uploadAllAttachments = async (values, formValue) => {
  const allAttachments = formValue?.question_group?.flatMap((qg) =>
    qg?.question?.filter((q) => q?.type === 'attachment')
  );
  const allEndpoints = allAttachments
    ?.map((q) => ({
      id: q.id,
      api: q?.api
        ? q?.api?.query_params
          ? `${q.api.endpoint}${q.api.query_params}`
          : q?.api?.endpoint
        : null,
      file: values?.[`${q.id}`],
      headers: q?.api?.headers || {},
      responseKey: q?.api?.response_key,
    }))
    .filter((q) => q.api && q.file);
  // If no endpoints, return the values as is
  if (!allEndpoints?.length) {
    const updatedValues = { ...values };
    allAttachments?.forEach((attachment) => {
      const file = values?.[`${attachment.id}`];
      updatedValues[attachment.id] = file;
    });
    return updatedValues;
  }
  // Upload all attachments
  const uploadPromises = allEndpoints
    .map((attachment) => {
      if (attachment?.file) {
        return new Promise((resolve, reject) => {
          const formData = new FormData();
          formData.append('file', attachment.file);
          fetch(attachment.api, {
            method: 'POST',
            body: formData,
            mode: 'cors',
            cache: 'no-cache',
            headers: {
              Accept: 'application/json',
              ...attachment.headers,
            },
          })
            .then((response) => response.json())
            .then((data) => {
              resolve({
                id: attachment.id,
                data: data?.[attachment.responseKey] || attachment.file,
              });
            })
            .catch((error) => {
              reject(error);
            });
        });
      }
      return null;
    })
    .filter((promise) => promise !== null);
  const results = await Promise.allSettled(uploadPromises);
  const successfulUploads = results
    .filter((result) => result.status === 'fulfilled')
    .map((result) => result.value);

  // Replace the values with the successful uploads
  const updatedValues = { ...values };
  successfulUploads.forEach((upload) => {
    updatedValues[upload.id] = upload.data;
  });
  return updatedValues;
};

// Helper functions for repeatable group completion logic
export const groupFilledQuestionsByInstance = (
  filledQuestions,
  questionIds
) => {
  const grouped = {};
  const relevantFilledItems = filledQuestions
    .filter((f) => {
      // to remove
      // const questionId = f.id.toString().includes('-')
      //   ? parseInt(f.id.toString().split('-')[0])
      //   : parseInt(f.id);
      // eol remove
      const questionId = f.id;
      return questionIds.find((id) => id === questionId);
    })
    .map((f) => f.id);

  for (const filledId of relevantFilledItems) {
    const [questionId, instanceId = 0] = filledId.split('-');
    if (!grouped[instanceId]) {
      grouped[instanceId] = [];
    }
    grouped[instanceId].push(questionId);
  }
  return grouped;
};

export const createQuestionRepeatIndexSuffix = (instanceId) =>
  parseInt(instanceId, 10) !== 0 ? `-${instanceId}` : '';

export const getSatisfiedDependencies = (
  questionsWithDeps,
  filledQuestions,
  instanceId,
  allQuestions = []
) => {
  const suffix = createQuestionRepeatIndexSuffix(instanceId);
  // Build answers map keyed by the field id as stored in `filledQuestions`.
  // Repeat-group fields are stored as `${id}${suffix}`; base-group (ancestor)
  // fields are stored with the bare id. Keeping both lets the recursive
  // ancestor walk resolve cross-group references correctly.
  const answers = filledQuestions.reduce((acc, f) => {
    acc[String(f.id)] = f.value;
    return acc;
  }, {});
  return questionsWithDeps.filter((q) => {
    // Suffix only the direct dependencies (which, like in `modifyDependency`,
    // are assumed to reference questions within the current repeat instance).
    // Ancestor deps are resolved by `isDependencyWithAncestorsSatisfied` using
    // `allQuestions`, so they stay keyed by the ancestor's bare id.
    const directDeps = (q?.dependency || []).map((d) => ({
      ...d,
      id: `${d.id}${suffix}`,
    }));
    const questionForEval = {
      ...q,
      dependency: directDeps,
    };
    return isDependencySatisfied(questionForEval, answers, allQuestions);
  });
};

export const checkIsRequiredDependencyAnswered = (
  satisfiedDependencies,
  filledQuestions,
  instanceId
) => {
  const filledIds = filledQuestions.map((f) => f.id.toString());
  const suffix = createQuestionRepeatIndexSuffix(instanceId);
  // respect is required dependency answered
  const isRequiredDependencyAnswered = satisfiedDependencies.filter((q) => {
    if (q?.required) {
      const qId = `${q.id}${suffix}`;
      return filledIds.includes(qId);
    }
    return false;
  });
  return isRequiredDependencyAnswered.length;
};

export const validateDisableDependencyQuestionInRepeatQuestionLevel = ({
  questionId,
  formRef,
  show_repeat_in_question_level,
  dependency_rule,
  dependency,
  repeat,
  group,
  allQuestions,
  isDisableFieldByDependency = false,
}) => {
  if (show_repeat_in_question_level && dependency && dependency?.length) {
    const modifiedDependency = dependency.map((d) => ({
      ...d,
      id: `${d.id}-${repeat}`,
    }));
    const fieldWithModifiedDeps = {
      id: questionId,
      dependency_rule,
      dependency: modifiedDependency,
    };

    // new dependency_rule validation
    const allValues = formRef.getFieldsValue();
    const answers = {};

    // Convert all form values to strings (to match dependency ID format)
    Object.keys(allValues).forEach((key) => {
      answers[String(key)] = allValues[key];
    });

    // Use isDependencySatisfied with recursive ancestor checks
    const dependenciesSatisfied = isDependencySatisfied(
      fieldWithModifiedDeps,
      answers,
      allQuestions || group?.question || [], // Pass all questions for recursive ancestor lookups
      show_repeat_in_question_level,
      isDisableFieldByDependency
    );
    return !dependenciesSatisfied;

    // TODO:: DELETE old validation
    // const unmatches = modifiedDependency
    //   .map((x) => {
    //     return validateDependency(x, formRef.getFieldValue(x.id));
    //   })
    //   .filter((x) => x === false);
    // return unmatches.length ? true : false;
    // EOL TODO:: DELETE
  }
  return false;
};

export const checkHideFieldsForRepeatInQuestionLevel = ({
  questionId,
  show_repeat_in_question_level,
  repeats,
  formRef,
  dependency_rule,
  dependency,
  group,
  allQuestions,
}) => {
  if (show_repeat_in_question_level && repeats) {
    const hideFields = repeats
      .map((repeat) => {
        return validateDisableDependencyQuestionInRepeatQuestionLevel({
          questionId,
          formRef,
          show_repeat_in_question_level,
          dependency_rule,
          dependency,
          repeat,
          group,
          allQuestions,
        });
      })
      .filter((x) => x);
    return hideFields?.length === repeats?.length;
  }
  return false;
};
