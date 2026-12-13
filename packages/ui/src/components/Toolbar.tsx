import type { AutoLayoutAlgorithm, EditorTool } from '@diagrav/core';
import {
  Badge,
  Button,
  DropdownItem,
  DropdownMenu,
  DropdownSeparator,
  Icon,
  Inline,
  SegmentedControl,
  Select,
  Separator,
  Tooltip,
  TopBar,
} from 'jenni-react';
import type { SampleEntry } from '../samples';
import { makeSampleDocId, type SavedUserDiagram } from '../storage/workspace';
import type { PanelState } from './DockWorkspace';

export type AppViewMode = 'editor' | 'readonly' | 'embed';
export type AppTheme = 'light' | 'dark';

export interface ToolbarProps {
  viewMode: AppViewMode;
  onViewModeChange: (mode: AppViewMode) => void;
  theme: AppTheme;
  onToggleTheme: () => void;
  samples: SampleEntry[];
  userDiagrams: SavedUserDiagram[];
  activeDocId: string;
  onSelectDocument: (docId: string) => void;
  onNewDiagram: () => void;
  tool: EditorTool;
  onToolChange: (tool: EditorTool) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  showGrid: boolean;
  onToggleGrid: () => void;
  onFitView: () => void;
  onViewJson: () => void;
  onExportSvg: () => void;
  onExportGraphMl: () => void;
  onImportJson: () => void;
  onAutoLayout: (algorithm: AutoLayoutAlgorithm) => void;
  panelStates: Record<string, PanelState>;
  hasNotes: boolean;
  onTogglePanel: (panelId: string) => void;
  onResetLayout: () => void;
}

export function Toolbar({
  viewMode,
  onViewModeChange,
  theme,
  onToggleTheme,
  samples,
  userDiagrams,
  activeDocId,
  onSelectDocument,
  onNewDiagram,
  tool,
  onToolChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  showGrid,
  onToggleGrid,
  onFitView,
  onViewJson,
  onExportSvg,
  onExportGraphMl,
  onImportJson,
  onAutoLayout,
  panelStates,
  hasNotes,
  onTogglePanel,
  onResetLayout,
}: ToolbarProps) {
  const notesOpen = Boolean(panelStates.notes?.open);

  return (
    <TopBar
      sticky
      start={
        <Inline gap="inline" align="center" style={{ flexWrap: 'nowrap' }}>
          <strong style={{ fontSize: 15, letterSpacing: '-0.02em', whiteSpace: 'nowrap' }}>
            Diagrav
          </strong>
          <Badge variant="soft" tone="accent" size="sm">
            v0.3
          </Badge>
          {viewMode !== 'embed' && (
            <>
              <Select
                size="sm"
                aria-label="Active diagram"
                value={activeDocId}
                onValueChange={onSelectDocument}
                style={{ width: 176 }}
              >
                {userDiagrams.length > 0 && (
                  <optgroup label="My Saved Diagrams">
                    {userDiagrams.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.document.meta.title}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Built-in Samples">
                  {samples.map((s) => (
                    <option key={s.id} value={makeSampleDocId(s.id)}>
                      {s.name}
                    </option>
                  ))}
                </optgroup>
              </Select>
              {viewMode === 'editor' && (
                <Tooltip content="New blank diagram (auto-saved locally)">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="plus"
                    iconOnly
                    aria-label="New diagram"
                    onClick={onNewDiagram}
                  />
                </Tooltip>
              )}
            </>
          )}
        </Inline>
      }
      center={
        <Inline gap="inline" align="center" style={{ flexWrap: 'nowrap' }}>
          <SegmentedControl
            size="sm"
            value={viewMode}
            onValueChange={(v) => onViewModeChange(v as AppViewMode)}
            options={[
              { value: 'editor', label: 'Editor' },
              { value: 'readonly', label: 'Readonly' },
              { value: 'embed', label: 'Embed' },
            ]}
          />
          {viewMode === 'editor' && (
            <>
              <Separator orientation="vertical" style={{ height: 18 }} />
              <SegmentedControl
                size="sm"
                value={tool}
                onValueChange={(v) => onToolChange(v as EditorTool)}
                options={[
                  { value: 'select', label: 'Select' },
                  { value: 'edge', label: 'Connect' },
                ]}
              />
              <Separator orientation="vertical" style={{ height: 18 }} />
              <Tooltip content="Undo (Cmd+Z)">
                <Button
                  size="sm"
                  variant="ghost"
                  icon="undo"
                  iconOnly
                  aria-label="Undo"
                  disabled={!canUndo}
                  onClick={onUndo}
                />
              </Tooltip>
              <Tooltip content="Redo (Cmd+Shift+Z)">
                <Button
                  size="sm"
                  variant="ghost"
                  icon="redo"
                  iconOnly
                  aria-label="Redo"
                  disabled={!canRedo}
                  onClick={onRedo}
                />
              </Tooltip>
            </>
          )}
          {viewMode !== 'embed' && (
            <>
              <Separator orientation="vertical" style={{ height: 18 }} />
              <Tooltip content="Toggle snap grid">
                <Button
                  size="sm"
                  variant={showGrid ? 'soft' : 'ghost'}
                  aria-pressed={showGrid}
                  onClick={onToggleGrid}
                >
                  Grid
                </Button>
              </Tooltip>
              <Tooltip content="Fit diagram to viewport">
                <Button size="sm" variant="ghost" icon="maximize" onClick={onFitView}>
                  Fit
                </Button>
              </Tooltip>
              {viewMode === 'editor' && (
                <DropdownMenu
                  align="end"
                  trigger={
                    <Button size="sm" variant="ghost" icon="layout">
                      Layout <Icon name="chevron-down" />
                    </Button>
                  }
                >
                  <DropdownItem icon="arrow-right" onClick={() => onAutoLayout('hierarchical-lr')}>
                    Hierarchical (Left → Right)
                  </DropdownItem>
                  <DropdownItem icon="arrow-down" onClick={() => onAutoLayout('hierarchical-tb')}>
                    Hierarchical (Top → Bottom)
                  </DropdownItem>
                  <DropdownItem icon="layout" onClick={() => onAutoLayout('grid')}>
                    Compact Grid
                  </DropdownItem>
                </DropdownMenu>
              )}
              <DropdownMenu
                align="end"
                trigger={
                  <Button size="sm" variant="ghost" icon="panel-left">
                    Panels <Icon name="chevron-down" />
                  </Button>
                }
              >
                <DropdownItem
                  role="menuitemcheckbox"
                  checked={Boolean(panelStates.properties?.open)}
                  onClick={() => onTogglePanel('properties')}
                >
                  Properties
                </DropdownItem>
                <DropdownItem
                  role="menuitemcheckbox"
                  checked={Boolean(panelStates.palette?.open)}
                  onClick={() => onTogglePanel('palette')}
                >
                  Palette
                </DropdownItem>
                <DropdownItem
                  role="menuitemcheckbox"
                  checked={Boolean(panelStates.overview?.open)}
                  onClick={() => onTogglePanel('overview')}
                >
                  Overview Minimap
                </DropdownItem>
                <DropdownItem
                  role="menuitemcheckbox"
                  checked={Boolean(panelStates.structure?.open)}
                  onClick={() => onTogglePanel('structure')}
                >
                  Structure Tree
                </DropdownItem>
                <DropdownItem
                  role="menuitemcheckbox"
                  checked={notesOpen}
                  onClick={() => onTogglePanel('notes')}
                >
                  Review Notes{hasNotes ? ' •' : ''}
                </DropdownItem>
                <DropdownSeparator />
                <DropdownItem icon="refresh" onClick={onResetLayout}>
                  Reset Panel Layout
                </DropdownItem>
              </DropdownMenu>
            </>
          )}
        </Inline>
      }
      end={
        <Inline gap="inline" align="center" style={{ flexWrap: 'nowrap' }}>
          <Tooltip content={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}>
            <Button
              size="sm"
              variant="ghost"
              icon={theme === 'dark' ? 'sun' : 'moon'}
              iconOnly
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={onToggleTheme}
            />
          </Tooltip>
          {viewMode !== 'embed' ? (
            <>
              {viewMode === 'editor' && (
                <Tooltip content="Open .diagrav.json, .svg backup, or .graphml">
                  <Button size="sm" variant="outline" icon="folder-open" onClick={onImportJson}>
                    Open
                  </Button>
                </Tooltip>
              )}
              <Tooltip content="Inspect syntax-highlighted .diagrav.json">
                <Button size="sm" variant="outline" icon="code" onClick={onViewJson}>
                  JSON
                </Button>
              </Tooltip>
              <DropdownMenu
                align="end"
                trigger={
                  <Button size="sm" variant="solid" icon="download">
                    Export <Icon name="chevron-down" />
                  </Button>
                }
              >
                <DropdownItem icon="image" onClick={onExportSvg}>
                  Export SVG (.svg, restorable)
                </DropdownItem>
                <DropdownItem icon="file-code" onClick={onExportGraphMl}>
                  Export GraphML (.graphml)
                </DropdownItem>
                <DropdownSeparator />
                <DropdownItem icon="code" onClick={onViewJson}>
                  View / Save JSON (.diagrav.json)
                </DropdownItem>
              </DropdownMenu>
            </>
          ) : (
            <Button size="sm" variant="solid" onClick={() => onViewModeChange('editor')}>
              Back to Editor
            </Button>
          )}
        </Inline>
      }
    />
  );
}
