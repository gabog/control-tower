import { createHash } from "node:crypto";
import { plainLocalPath } from "./cards.mjs";
import { clean } from "./events.mjs";

const byName = new Intl.Collator(undefined, {numeric:true, sensitivity:"base"});
const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const detailOrder = (a,b) => !a || !b ? Number(!a) - Number(!b) : byName.compare(a,b);
const nameOf = row => clean(row?.name || row?.title, 120);

/** Follow recorded parents even when the intermediate session has no visible board card. */
export function projectRelationships(rows, hasRoots) {
    let incomplete = !hasRoots;
    const ancestors = new Map(), projects = [];
    for (const [id,row] of rows) {
        if (row.project_root && row.visible) projects.push({id, name:nameOf(row) || "New session"});
        if (ancestors.has(id)) continue;
        const path = [], seen = new Set();
        let next = id, inherited = [];
        while (next && !ancestors.has(next)) {
            const parent = rows.get(next);
            if (!parent || parent.duplicate || seen.has(next) || (parent.parent_workspace_id && !parent.workspace_parent_session_id && !parent.parent_session_id)) {
                incomplete = true;
                for (const visited of path) ancestors.set(visited, null);
                path.length = 0;
                break;
            }
            seen.add(next); path.push(next); next = parent.parent_session_id;
        }
        if (next && ancestors.has(next)) inherited = ancestors.get(next);
        for (const child of path.reverse()) {
            const parent = rows.get(child).parent_session_id;
            if (inherited && rows.get(parent)?.project_root && parent !== child) inherited = [parent, ...inherited];
            ancestors.set(child,inherited);
        }
    }
    projects.sort((a,b) => byName.compare(a.name,b.name) || compare(a.id,b.id));
    return {projects, ancestors, incomplete};
}

/** Sets the distinct Location and coordinating Project fields without changing the existing display label. */
export function addRelationships(card, row, rows, locations, relationships) {
    card.projectIds = relationships.ancestors.get(card.id) || [];
    card.parentName = nameOf(rows.get(card.parentId));
    card.locationId = row?.location_id || "";
    if (card.locationId || card.chat || card.sessionKind === "project" || !card.project || card.project === "Other") return;
    const path = plainLocalPath(card.cwd), repositoryUrl = card.repositoryUrl;
    if (!path && !repositoryUrl) return;
    // Disk-only sessions have no registration ID. The name alone cannot distinguish two folders.
    const identity = path ? path.replace(/\\/g,"/") : repositoryUrl;
    card.locationId = "disk:" + createHash("sha256").update(identity).digest("hex");
    locations.set(card.locationId, {id:card.locationId, name:card.project, kind:"unknown", path, repositoryUrl});
}

/** Sorts locations by name, path, URL and ID and supplies the folder text for display. */
export function sortedLocations(locations) {
    return [...locations.values()].map(item => ({...item, displayPath:plainLocalPath(item.path)}))
        .sort((a,b) => byName.compare(a.name,b.name) || detailOrder(a.displayPath,b.displayPath)
            || detailOrder(a.repositoryUrl,b.repositoryUrl) || compare(a.id,b.id));
}

/** Only a unique name from an older profile can be translated to a registered location without guessing. */
export function migratedLocations(saved, locations) {
    return [...new Set(saved.map(value => {
        if (locations.has(value)) return value;
        const matches = [...locations.values()].filter(l => l.name === value);
        return matches.length === 1 ? matches[0].id : value;
    }))];
}
