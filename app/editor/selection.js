// Selection state transitions for the scene editor.
//
// `selected` is the primary/last-selected item; `selectedIds` is the ordered
// object selection; `cameraInSelection` is separate so a range can include the
// camera while an object stays primary (invariants 51/88 in
// docs/invariants/scene-editor.md, 63 in camera-grid.md). Rendering and DOM
// updates stay in scene3d; these functions own only the state transition so
// pick, outliner and API paths cannot drift.

function hasAll(ids, selectedIds) {
  return ids.length > 0 && ids.every((id) => selectedIds.includes(id));
}

export function selectObjectInState(state, id, { additive = false, pinned = false } = {}) {
  if (!id) return clearSelectionInState(state);
  state.inspectorDismissed = Boolean(pinned);
  state.selectionAnchor = { kind: 'object', id };
  if (!additive) {
    state.cameraInSelection = false;
    state.selectedIds = [id];
    state.selectedGroups = [];
    state.selected = { kind: 'object', id };
    return true;
  }
  if (state.selectedIds.includes(id)) {
    state.selectedIds = state.selectedIds.filter((entry) => entry !== id);
    if (state.selected?.kind === 'object' && state.selected.id === id) {
      const last = state.selectedIds[state.selectedIds.length - 1];
      state.selected = last ? { kind: 'object', id: last } : null;
    }
  } else {
    state.selectedIds = [...state.selectedIds, id];
    state.selected = { kind: 'object', id };
  }
  return true;
}

export function selectCameraInState(state, { additive = false, pinned = false, id = null } = {}) {
  const cameras = Array.isArray(state.cameras) && state.cameras.length
    ? state.cameras
    : (state.camera ? [state.camera] : []);
  if (state.camera && !cameras.includes(state.camera)) cameras.push(state.camera);
  const requested = id || state.activeCameraId || 'camera';
  const record = cameras.find((camera) => camera.id === requested)
    || cameras.find((camera) => camera.id === state.activeCameraId)
    || cameras[0]
    || state.camera;
  if (!record) return false;
  state.cameras = cameras;
  if (!state.cameras.includes(record)) state.cameras.push(record);
  state.camera = record;
  state.activeCameraId = record.id || 'camera';
  state.inspectorDismissed = Boolean(pinned);
  state.selectionAnchor = { kind: 'camera', id: state.activeCameraId };
  state.cameraInSelection = true;
  if (!additive) {
    state.selectedIds = [];
    state.selectedGroups = [];
  }
  state.selected = { kind: 'camera', id: state.activeCameraId };
  return true;
}

export function clearSelectionInState(state) {
  state.selected = null;
  state.selectedIds = [];
  state.selectedGroups = [];
  state.cameraInSelection = false;
  state.selectionAnchor = null;
  return true;
}

export function selectObjectSetInState(state, ids, {
  additive = false,
  primary = null,
  validIds = null,
} = {}) {
  const exists = validIds
    ? (id) => validIds.includes(id)
    : () => true;
  const valid = ids.filter(exists);
  if (!valid.length) return false;
  if (additive && hasAll(valid, state.selectedIds)) {
    state.selectedIds = state.selectedIds.filter((id) => !valid.includes(id));
  } else if (additive) {
    state.selectedIds = [
      ...state.selectedIds,
      ...valid.filter((id) => !state.selectedIds.includes(id)),
    ];
  } else {
    state.selectedIds = [...new Set(valid)];
    state.selectedGroups = [];
  }
  const last = primary && state.selectedIds.includes(primary)
    ? primary
    : state.selectedIds[state.selectedIds.length - 1];
  state.selected = last ? { kind: 'object', id: last } : null;
  return true;
}

export function selectObjectIdsExact(state, ids, camera = false) {
  const valid = ids.filter((id) => state.objects.some((object) => object.id === id));
  state.selectedIds = valid;
  state.selectedGroups = [];
  state.cameraInSelection = Boolean(camera);
  state.selected = camera
    ? { kind: 'camera' }
    : valid.length
      ? { kind: 'object', id: valid[valid.length - 1] }
      : null;
  state.selectionAnchor = camera
    ? { kind: 'camera' }
    : valid.length
      ? { kind: 'object', id: valid[valid.length - 1] }
      : null;
  return valid;
}
