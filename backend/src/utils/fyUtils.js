/**
 * Get Financial Year from a date string or Date object
 * Assumes Indian Financial Year (April 1st to March 31st)
 * @param {Date|string} date 
 * @returns {string} e.g. "2025-2026"
 */
export const getFYFromDate = (date) => {
    const d = new Date(date);
    const month = d.getMonth(); // 0-indexed (0 = Jan, 3 = April)
    const year = d.getFullYear();

    if (month >= 3) {
        // From April to December
        return `${year}-${year + 1}`;
    } else {
        // From January to March
        return `${year - 1}-${year}`;
    }
};

/**
 * Get the short version of the Financial Year string (e.g. "25-26")
 * @param {string} fy e.g. "2025-2026"
 * @returns {string} e.g. "25-26"
 */
export const getShortFY = (fy) => {
    if (!fy || !fy.includes('-')) return '';
    const parts = fy.split('-');
    return `${parts[0].slice(-2)}-${parts[1].slice(-2)}`;
};

/**
 * Check if a date belongs to a specific Financial Year
 * @param {Date|string} date 
 * @param {string} fyName e.g. "2025-2026"
 * @returns {boolean}
 */
export const isDateInFY = (date, fyName) => {
    return getFYFromDate(date) === fyName;
};

const ISO_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/;
const FY_NAME_RE = /^(\d{4})-(\d{4})$/;

/**
 * Parse a Date or YYYY-MM-DD / ISO timestamp into a strict UTC calendar date
 * (00:00:00.000Z), validating real calendar dates including leap years.
 * Rejects impossible calendar dates such as 2026-02-29 or 2027-04-31.
 *
 * @param {Date|string|null|undefined} value
 * @returns {{ year: number, month: number, day: number, ymd: string, date: Date } | null}
 */
export const parseUtcDateOnly = (value) => {
    if (value === null || value === undefined || value === '') return null;

    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return null;
        const year = value.getUTCFullYear();
        const month = value.getUTCMonth() + 1;
        const day = value.getUTCDate();
        const ymd = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        return { year, month, day, ymd, date: new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0)) };
    }

    const raw = String(value).trim();
    const ymdMatch = ISO_YMD_RE.exec(raw);
    if (ymdMatch) {
        const year = Number(ymdMatch[1]);
        const month = Number(ymdMatch[2]);
        const day = Number(ymdMatch[3]);
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;

        // If the string carries an explicit non-UTC timezone offset (e.g. +05:30 or -05:00),
        // honor the instant's UTC calendar date only when time+offset is present;
        // for date-only ("YYYY-MM-DD") or UTC ("...Z"), enforce strict calendar validity directly.
        const hasOffset = /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?[+-]\d{2}:?\d{2}$/.test(raw);
        const probe = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
        if (
            probe.getUTCFullYear() !== year
            || probe.getUTCMonth() !== month - 1
            || probe.getUTCDate() !== day
        ) {
            return null;
        }
        if (hasOffset) {
            const parsed = new Date(raw);
            if (Number.isNaN(parsed.getTime())) return null;
            // Preserve the local calendar date represented in the input string (YYYY-MM-DD prefix)
            // so e.g. 2027-03-31T23:59:59+05:30 stays 2027-03-31 rather than shifting day.
            const ymd = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            return { year, month, day, ymd, date: probe };
        }
        const ymd = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        return { year, month, day, ymd, date: probe };
    }

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return null;
    return parseUtcDateOnly(parsed);
};

export const formatUtcYmd = (value) => {
    const p = parseUtcDateOnly(value);
    return p ? p.ymd : '';
};

/**
 * Parse and validate an Indian Financial Year label (strictly "YYYY-YYYY" with endYear === startYear + 1).
 * Returns statutory Indian FY bounds (01-04-YYYY to 31-03-(YYYY+1) UTC midnight).
 *
 * @param {string} name
 * @returns {{
 *   name: string,
 *   shortName: string,
 *   startYear: number,
 *   endYear: number,
 *   statutoryStartYmd: string,
 *   statutoryEndYmd: string,
 *   statutoryStartDate: Date,
 *   statutoryEndDate: Date,
 * } | null}
 */
export const parseIndianFYName = (name) => {
    const trimmed = String(name || '').trim();
    const m = FY_NAME_RE.exec(trimmed);
    if (!m) return null;
    const startYear = Number(m[1]);
    const endYear = Number(m[2]);
    if (startYear < 1950 || startYear > 2150) return null;
    if (endYear !== startYear + 1) return null;

    const statutoryStartDate = new Date(Date.UTC(startYear, 3, 1, 0, 0, 0, 0));
    const statutoryEndDate = new Date(Date.UTC(endYear, 2, 31, 0, 0, 0, 0));
    return {
        name: trimmed,
        shortName: getShortFY(trimmed),
        startYear,
        endYear,
        statutoryStartYmd: `${startYear}-04-01`,
        statutoryEndYmd: `${endYear}-03-31`,
        statutoryStartDate,
        statutoryEndDate,
    };
};

/** Maximum exceptional accounting period span under Indian Companies Act Sec 2(41) (~18 months). */
export const MAX_EXCEPTIONAL_PERIOD_DAYS = 550;

/**
 * Validate Financial Year name + startDate + endDate consistency under Indian statutory rules.
 * Keeps statutory tax period (01-04-YYYY to 31-03-(YYYY+1)) explicitly distinct for exceptional periods.
 *
 * @param {{ name: string, startDate: any, endDate: any, isExceptionalPeriod?: boolean }} input
 * @returns {{
 *   valid: boolean,
 *   errors: string[],
 *   parsedName: ReturnType<typeof parseIndianFYName>,
 *   start: ReturnType<typeof parseUtcDateOnly>,
 *   end: ReturnType<typeof parseUtcDateOnly>,
 *   isStatutoryMatch: boolean,
 * }}
 */
export const validateIndianFYDates = ({ name, startDate, endDate, isExceptionalPeriod = false }) => {
    const errors = [];
    const parsedName = parseIndianFYName(name);
    if (!parsedName) {
        errors.push(
            'Financial Year name must follow Indian statutory format "YYYY-YYYY" with consecutive years (e.g., "2026-2027").',
        );
    }

    const start = parseUtcDateOnly(startDate);
    if (!start) {
        errors.push('Start date must be a valid calendar date (YYYY-MM-DD).');
    }

    const end = parseUtcDateOnly(endDate);
    if (!end) {
        errors.push('End date must be a valid calendar date (YYYY-MM-DD).');
    }

    if (start && end && end.date.getTime() <= start.date.getTime()) {
        errors.push('End date must be strictly after start date.');
    }

    const isStatutoryMatch = Boolean(
        parsedName
        && start
        && end
        && start.ymd === parsedName.statutoryStartYmd
        && end.ymd === parsedName.statutoryEndYmd,
    );

    if (parsedName && start && end && end.date.getTime() > start.date.getTime()) {
        if (!isExceptionalPeriod && !isStatutoryMatch) {
            errors.push(
                `Financial Year "${parsedName.name}" must start on ${parsedName.statutoryStartYmd} and end on ${parsedName.statutoryEndYmd} `
                + `(received ${start.ymd} to ${end.ymd}). Use an authorized exceptional financial period with legal justification and supporting evidence if legally required.`,
            );
        }

        if (isExceptionalPeriod) {
            const spanDays = Math.round((end.date.getTime() - start.date.getTime()) / (24 * 60 * 60 * 1000)) + 1;
            if (spanDays > MAX_EXCEPTIONAL_PERIOD_DAYS) {
                errors.push(
                    `Exceptional financial period cannot exceed ${MAX_EXCEPTIONAL_PERIOD_DAYS} days (~18 months; requested ${spanDays} days).`,
                );
            }
            if (start.year < parsedName.startYear - 1 || end.year > parsedName.endYear + 1) {
                errors.push(
                    `Exceptional financial period dates (${start.ymd} to ${end.ymd}) are inconsistent with Financial Year label "${parsedName.name}".`,
                );
            }
        }
    }

    return {
        valid: errors.length === 0,
        errors,
        parsedName,
        start,
        end,
        isStatutoryMatch,
    };
};
