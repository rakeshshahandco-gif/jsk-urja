import { AccountLedger } from '../models/accountLedger.model.js';
import { AccountGroup } from '../models/accountGroup.model.js';
import logger from './logger.js';
import mongoose from 'mongoose';

/**
 * Normalizes a name for fuzzy matching (removes special chars, extra spaces, etc.)
 */
export const normalizeName = (name) => {
    if (!name) return '';
    return name
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, ' ') // Replace non-alphanumeric with space
        .replace(/\s+/g, ' ')       // Collapse multiple spaces
        .trim();
};

/**
 * Resolves Account Group ID by name
 */
export const getGroupIdByName = async (groupName) => {
    const group = await AccountGroup.findOne({ name: groupName }).select('_id').lean();
    return group?._id || null;
};

/**
 * Finds a matching ledger for a customer or supplier.
 * Matching priority:
 * A. GSTIN match
 * B. PAN match
 * C. Exact entity name match
 * D. Name + City match
 * E. Mobile/email match if available
 */
export const findMatchingLedger = async ({ name, city, gstin, pan, mobile, email, type }) => {
    if (!name) return null;

    // 1. GSTIN Match
    if (gstin && gstin.trim()) {
        const match = await AccountLedger.findOne({ gstin: gstin.trim(), type }).lean();
        if (match) return match;
    }

    // 2. PAN Match
    if (pan && pan.trim()) {
        const match = await AccountLedger.findOne({ pan: pan.trim(), type }).lean();
        if (match) return match;
    }

    // 3. Exact Name Match (Case-insensitive)
    const exactNameRegex = new RegExp(`^\\s*${name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
    const nameMatch = await AccountLedger.findOne({ name: exactNameRegex, type }).lean();
    if (nameMatch) return nameMatch;

    // 4. Name + City Match
    if (city && city.trim()) {
        const nameCity = `${name.trim()} - ${city.trim()}`;
        const nameCityRegex = new RegExp(`^\\s*${nameCity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
        const cityMatch = await AccountLedger.findOne({ name: nameCityRegex, type }).lean();
        if (cityMatch) return cityMatch;
    }

    // 5. Mobile/Email Match
    if (mobile || email) {
        const query = { type, $or: [] };
        if (mobile && mobile.trim()) query.$or.push({ mobile: mobile.trim() });
        if (email && email.trim()) query.$or.push({ email: email.trim().toLowerCase() });
        
        if (query.$or.length > 0) {
            const contactMatch = await AccountLedger.findOne(query).lean();
            if (contactMatch) return contactMatch;
        }
    }

    // 6. Fuzzy Match (Possible Duplicate)
    const normalizedTarget = normalizeName(name);
    const allLedgersOfType = await AccountLedger.find({ type }).select('name').lean();
    for (const ledger of allLedgersOfType) {
        if (normalizeName(ledger.name) === normalizedTarget) {
            return ledger; // Found a fuzzy match
        }
    }

    return null;
};

const isCustomerTypeLedger = (l) =>
    !!l && (l.type === 'Customer' || l.referenceModel === 'Customer' || l.isCustomer === true);
const isUsableLedger = (l) => !!l && l.status !== 'Inactive' && l.isDeleted !== true;

/**
 * AUTHORITATIVE, READ-ONLY customer -> accounting ledger resolution.
 * Used by BOTH the Ledger Linking Utility (preview/apply) and Receipt Entry, so they can never disagree.
 * Never creates or modifies anything.
 *
 * Order:
 *   1. customer.ledgerId  -> the exact stored ledger, if it exists in this company, is Customer-type and active.
 *      (It stays valid even when the ledger's back-reference points to another/deleted duplicate customer.)
 *   2. a Customer ledger whose referenceId is this customer.
 *   3. an existing Customer ledger matched by GSTIN / exact name / normalized name (findMatchingLedger).
 *
 * Returns { ledger, source, ownership, staleReason }.
 *   source: 'stored-ledgerId' | 'reference-match' | 'gstin-or-name-match' | null
 *   ownership (stored-ledgerId only): 'self' | 'unreferenced' | 'deleted-customer' | 'other-active-customer'
 */
export const resolveCustomerLedger = async (customer) => {
    if (!customer) return { ledger: null, source: null, ownership: null, staleReason: 'customer-not-found' };

    let staleReason = null;

    if (customer.ledgerId) {
        const stored = await AccountLedger.findById(customer.ledgerId).lean();
        if (!stored) staleReason = 'stored-ledger-not-found-in-company';
        else if (!isCustomerTypeLedger(stored)) staleReason = 'stored-ledger-not-customer-type';
        else if (!isUsableLedger(stored)) staleReason = 'stored-ledger-inactive';
        else {
            let ownership = 'self';
            if (!stored.referenceId) {
                ownership = 'unreferenced';
            } else if (String(stored.referenceId) !== String(customer._id)) {
                const CustomerModel = mongoose.models.Customer || (await import('../models/customer.model.js')).default;
                const owner = await CustomerModel.findById(stored.referenceId).select('isDeleted').lean();
                ownership = !owner || owner.isDeleted ? 'deleted-customer' : 'other-active-customer';
            }
            return { ledger: stored, source: 'stored-ledgerId', ownership, staleReason: null };
        }
    }

    if (customer._id) {
        const byRef = await AccountLedger.findOne({ referenceId: customer._id, referenceModel: 'Customer' }).lean();
        if (byRef && isUsableLedger(byRef)) {
            return { ledger: byRef, source: 'reference-match', ownership: 'self', staleReason };
        }
    }

    const matched = await findMatchingLedger({
        name: customer.company || customer.customerName,
        city: customer.city || '',
        gstin: customer.gstNumber || '',
        type: 'Customer',
    });
    if (matched && isUsableLedger(matched)) {
        return { ledger: matched, source: 'gstin-or-name-match', ownership: null, staleReason };
    }

    return { ledger: null, source: null, ownership: null, staleReason: staleReason || 'no-ledger-found' };
};

/**
 * Creates and/or links a ledger for a Customer or Supplier
 */
export const autoLinkEntityLedger = async (entity, entityType, session = null) => {
    try {
        const isCustomer = entityType === 'Customer';
        const name = isCustomer ? (entity.company || entity.customerName) : entity.supplierName;
        const city = entity.city || '';
        const gstin = entity.gstNumber || '';
        const pan = isCustomer ? '' : (entity.panNumber || ''); // Customers usually don't have separate PAN field in this model
        
        // Extract mobile/email safely
        let mobile = '';
        let email = '';
        if (isCustomer) {
            const primaryContact = entity.contactPersons?.find(c => c.isPrimary) || entity.contactPersons?.[0];
            mobile = primaryContact?.mobile || '';
            email = entity.companyEmail || primaryContact?.email || '';
        } else {
            mobile = entity.phone || '';
            email = entity.email || '';
        }

        // 1. Check if already linked correctly
        if (entity.ledgerId) {
            const existing = await AccountLedger.findById(entity.ledgerId).lean();
            if (existing && existing.referenceId?.toString() === entity._id.toString()) {
                return entity.ledgerId;
            }
        }

        // 2. Try to find an existing matching ledger
        const matchedLedger = await findMatchingLedger({
            name, city, gstin, pan, mobile, email,
            type: entityType
        });

        if (matchedLedger) {
            // Link existing ledger to entity
            await entity.constructor.updateOne(
                { _id: entity._id },
                { $set: { ledgerId: matchedLedger._id } },
                { session }
            );
            
            // Link entity to ledger if not already linked
            if (!matchedLedger.referenceId) {
                await AccountLedger.updateOne(
                    { _id: matchedLedger._id },
                    { 
                        $set: { 
                            referenceId: entity._id, 
                            referenceModel: entityType,
                            isCustomer: isCustomer,
                            isSupplier: !isCustomer
                        } 
                    },
                    { session }
                );
            }
            
            return matchedLedger._id;
        }

        // 3. Create new ledger if no match found
        const groupName = isCustomer ? 'Sundry Debtors' : 'Sundry Creditors';
        const groupId = await getGroupIdByName(groupName);
        
        const ledgerName = city ? `${name.trim()} - ${city.trim()}` : name.trim();
        
        // Ensure ledgerName is unique (append random or serial if needed, but uniqueness is enforced in model)
        let finalLedgerName = ledgerName;
        let counter = 1;
        while (await AccountLedger.exists({ name: new RegExp(`^${finalLedgerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') })) {
            finalLedgerName = `${ledgerName} (${counter})`;
            counter++;
        }

        const newLedger = await AccountLedger.create([{
            name: finalLedgerName,
            underGroup: groupId,
            groupName: groupName,
            type: entityType,
            isCustomer: isCustomer,
            isSupplier: !isCustomer,
            referenceId: entity._id,
            referenceModel: entityType,
            openingBalance: entity.openingBalance || 0,
            drCr: isCustomer ? (entity.drCr || 'Dr') : (entity.openingBalanceDrCr || 'Cr'),
            currentBalance: isCustomer 
                ? (entity.drCr === 'Cr' ? -(entity.openingBalance || 0) : (entity.openingBalance || 0))
                : (entity.openingBalanceDrCr === 'Cr' ? -(entity.openingBalance || 0) : (entity.openingBalance || 0)),
            gstin,
            pan,
            mobile,
            email,
            city,
            address: entity.address || '',
            state: entity.state || '',
            pincode: entity.pincode || '',
            createdBy: entity.createdBy || null
        }], { session });

        const ledgerId = newLedger[0]._id;

        // Update entity with new ledgerId
        await entity.constructor.updateOne(
            { _id: entity._id },
            { $set: { ledgerId: ledgerId } },
            { session }
        );

        return ledgerId;
    } catch (error) {
        logger.error(`Error in autoLinkEntityLedger for ${entityType}:`, error);
        return null;
    }
};

/**
 * Creates and/or links a ledger for a Cash or Bank Account
 */
export const autoLinkCashBankLedger = async (account, session = null) => {
    try {
        const isBank = account.accountType === 'Bank';
        const name = account.accountName;
        
        // 1. Check if already linked correctly
        if (account.ledgerId) {
            const existing = await AccountLedger.findById(account.ledgerId).lean();
            if (existing && existing.referenceId?.toString() === account._id.toString()) {
                return account.ledgerId;
            }
        }
        
        // Check by referenceId even if account.ledgerId is missing (legacy data)
        const byRef = await AccountLedger.findOne({ referenceId: account._id, referenceModel: 'CashBankAccount' }).lean();
        if (byRef) {
            // Update the account document if session is not provided, otherwise use updateOne
            if (session) {
                await account.constructor.updateOne({ _id: account._id }, { $set: { ledgerId: byRef._id } }, { session });
            } else {
                await account.constructor.updateOne({ _id: account._id }, { $set: { ledgerId: byRef._id } });
            }
            return byRef._id;
        }

        // 2. Try to find an existing matching ledger by name
        const exactNameRegex = new RegExp(`^\\s*${name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
        const matchedLedger = await AccountLedger.findOne({ 
            name: exactNameRegex, 
            type: isBank ? 'Bank' : 'Cash' 
        }).lean();

        if (matchedLedger) {
            // Link existing ledger to account
            const updateAcc = { $set: { ledgerId: matchedLedger._id } };
            if (session) {
                await account.constructor.updateOne({ _id: account._id }, updateAcc, { session });
                await AccountLedger.updateOne(
                    { _id: matchedLedger._id },
                    { $set: { referenceId: account._id, referenceModel: 'CashBankAccount', isBank, isCashLedger: !isBank } },
                    { session }
                );
            } else {
                await account.constructor.updateOne({ _id: account._id }, updateAcc);
                await AccountLedger.updateOne(
                    { _id: matchedLedger._id },
                    { $set: { referenceId: account._id, referenceModel: 'CashBankAccount', isBank, isCashLedger: !isBank } }
                );
            }
            return matchedLedger._id;
        }

        // 3. Create new ledger
        const groupName = isBank ? 'Bank Accounts' : 'Cash-in-Hand';
        const groupId = await getGroupIdByName(groupName);
        
        const newLedgerData = {
            name: name.trim(),
            underGroup: groupId,
            groupName: groupName,
            type: isBank ? 'Bank' : 'Cash',
            isBank: isBank,
            isCashLedger: !isBank,
            referenceId: account._id,
            referenceModel: 'CashBankAccount',
            openingBalance: account.openingBalance || 0,
            drCr: 'Dr',
            currentBalance: account.openingBalance || 0,
            createdBy: account.createdBy || null
        };

        const newLedger = await AccountLedger.create([newLedgerData], { session });
        const ledgerId = newLedger[0]._id;

        // Update account with new ledgerId
        if (session) {
            await account.constructor.updateOne({ _id: account._id }, { $set: { ledgerId } }, { session });
        } else {
            await account.constructor.updateOne({ _id: account._id }, { $set: { ledgerId } });
        }

        return ledgerId;
    } catch (error) {
        logger.error(`Error in autoLinkCashBankLedger:`, error);
        return null;
    }
};
