import {
  Ctx2UiSurfaceRuntime,
  createUiSurfaceInvocation,
  createUiSurfaceResult,
  createUiSemanticLayoutNode,
  type Ctx2UiRoot,
} from '@manatos/shared-ui';

/** One physical picture-editor child. Angular owns the canvas and private image
 * buffers; CTX2 only owns typed Control/State/Layout/Data scalar metadata.
 * Neither an old path nor a raw Entry snapshot can confer ownership. */
export function createNgNativePictureEditorSurface(
  root: Ctx2UiRoot,
  parent: Ctx2UiSurfaceRuntime,
  field: string,
  totalFiles: number,
): Ctx2UiSurfaceRuntime {
  if (
    !root.isReady ||
    !parent.isActive ||
    root.context.getNode(parent.levelPath) !== parent.level ||
    parent.hasChild() ||
    !field ||
    !Number.isSafeInteger(totalFiles) ||
    totalFiles < 1
  ) {
    throw new Error('Native picture editor requires an available physical Entry parent');
  }
  const parentControl = parent.nodes.control;
  if (parentControl.getChild('kind')?.getValue() !== 'entry') {
    throw new Error('Native picture editor parent must be a real Entry');
  }
  const invocation = createUiSurfaceInvocation({ params: { field } });
  const editor = createUiSemanticLayoutNode(
    'picture-editor',
    'editor',
    'PictureEditor',
    '[data-picture-editor]',
  );
  const actions = createUiSemanticLayoutNode(
    'picture-actions',
    'actions',
    'PictureEditorActions',
    '[data-picture-editor-actions]',
  );
  const nativeLayout = (value: ReturnType<typeof createUiSemanticLayoutNode>) => {
    const metadata = Object.getOwnPropertyDescriptor(
      value,
      Symbol.for('manatos.ctx.node-properties'),
    )?.value;
    if (!metadata || typeof metadata !== 'object')
      throw new Error('Picture editor semantic layout metadata missing');
    return metadata;
  };
  const surface = new Ctx2UiSurfaceRuntime(
    root,
    {
      host: 'popup',
      kind: 'picture-editor',
      instanceId: `ng-picture-editor-${++pictureSequence}`,
    },
    (nodes) => {
      nodes.control.addChild('invocation', undefined, null, 'ui-invocation').populate(invocation);
      nodes.control
        .addChild('result', undefined, null, 'ui-result')
        .populate(createUiSurfaceResult());
      nodes.state.addChild('currentIndex', 0);
      nodes.state.addChild('busy', false);
      nodes.state.addChild('error', null);
      nodes.layout.addChild('editor', nativeLayout(editor), null, 'ui-layout-node');
      nodes.layout.addChild('actions', nativeLayout(actions), null, 'ui-layout-node');
      nodes.data.addChild('field', field);
      nodes.data.addChild('totalFiles', totalFiles);
    },
    parent,
    undefined,
    'recoverable',
  );
  if (surface.levelPath !== `${parent.levelPath}.level`) {
    surface.dispose();
    throw new Error('Picture editor native child path mismatch');
  }
  return surface;
}
let pictureSequence = 0;
