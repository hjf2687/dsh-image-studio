export const styles = String.raw`
.ims-root{--ims-accent:var(--dsw-alias-state-business-primary);--ims-text:var(--dsw-alias-label-primary);--ims-secondary:var(--dsw-alias-label-secondary);--ims-tertiary:var(--dsw-alias-label-tertiary);--ims-border:var(--dsw-alias-border-l2);--ims-surface:var(--dsw-alias-card-fill);--ims-surface-hover:var(--dsw-alias-card-fill-hover);--ims-bg:var(--dsw-alias-bg-module-platform);height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--ims-bg);color:var(--ims-text);font-family:inherit;font-size:13px;line-height:1.55;box-sizing:border-box}
.ims-root *,.ims-root *::before,.ims-root *::after,.ims-tool-view *,.ims-tool-view *::before,.ims-tool-view *::after{box-sizing:border-box}
.ims-root button,.ims-root input,.ims-root textarea,.ims-root select,.ims-tool-view button{font:inherit}
.ims-root button,.ims-root a,.ims-tool-view a{touch-action:manipulation}
.ims-root button{cursor:pointer}
.ims-root button:disabled{cursor:not-allowed;opacity:.45}
.ims-root button:focus-visible,.ims-root a:focus-visible,.ims-root input:focus-visible,.ims-root textarea:focus-visible,.ims-root select:focus-visible,.ims-tool-view a:focus-visible,.ims-tool-view summary:focus-visible{outline:2px solid var(--ims-accent);outline-offset:2px}
.ims-root h1,.ims-root h2,.ims-root h3,.ims-root p{margin:0}
.ims-root h1{font-size:17px;line-height:1.25;letter-spacing:.01em}
.ims-root h2{font-size:18px;line-height:1.35;font-weight:600}
.ims-root h3{font-size:14px;line-height:1.4;font-weight:600}
.ims-header{height:72px;min-height:72px;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:20px;padding:0 24px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);position:relative;z-index:2}
.ims-brand{display:flex;align-items:center;gap:11px;min-width:0}
.ims-brand-mark{width:38px;height:38px;display:grid;place-items:center;border-radius:12px;background:var(--dsw-alias-state-business-tertiary);color:var(--ims-accent);flex:none}
.ims-brand p{font-size:11px;color:var(--ims-tertiary);margin-top:2px}
.ims-tabs{display:flex;align-items:center;gap:4px;padding:4px;border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.ims-tab{height:34px;display:flex;align-items:center;gap:7px;padding:0 14px;border:0;border-radius:9px;background:transparent;color:var(--ims-secondary);transition:background .18s ease,color .18s ease}
.ims-tab.ims-active{background:var(--dsw-alias-button-ghost-active-fill);color:var(--ims-text);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.06)}
.ims-tab-count{font-size:10px;min-width:18px;height:18px;display:grid;place-items:center;padding:0 4px;border-radius:9px;background:var(--dsw-alias-interactive-bg-active);color:var(--ims-tertiary);font-variant-numeric:tabular-nums}
.ims-header-status{justify-self:end;display:flex;align-items:center;gap:7px;color:var(--ims-tertiary);font-size:12px}
.ims-status-dot,.ims-enabled-dot,.ims-disabled-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-success-primary);display:inline-block;flex:none}
.ims-status-dot.ims-status-off,.ims-disabled-dot{background:var(--dsw-alias-state-idle-primary)}
.ims-content{flex:1;min-height:0;overflow:auto;position:relative;padding:28px 30px 40px;scrollbar-gutter:stable}
.ims-tab-panel[hidden]{display:none}
.ims-create-page,.ims-gallery-page,.ims-settings-page{max-width:1480px;margin:0 auto;animation:ims-enter .22s ease-out}
.ims-eyebrow{display:block;color:var(--ims-accent);font-size:10px;font-weight:650;letter-spacing:.14em;line-height:1.4;margin-bottom:5px}
.ims-section-heading,.ims-page-heading,.ims-subheading,.ims-config-title,.ims-editor-heading,.ims-tree-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.ims-section-heading{align-items:center}
.ims-section-heading>span,.ims-page-heading>span,.ims-subheading>span{color:var(--ims-tertiary);font-size:12px}
.ims-page-heading{align-items:center;margin-bottom:24px}
.ims-page-heading p,.ims-editor-heading p,.ims-config-title p{color:var(--ims-secondary);margin-top:5px;max-width:660px}
.ims-key-hint{font-size:11px!important;color:var(--ims-tertiary)}
.ims-create-grid{display:grid;grid-template-columns:minmax(0,1fr) 330px;gap:20px;align-items:start}
.ims-editor-card,.ims-params-card,.ims-results,.ims-preferences,.ims-config-workspace{background:var(--ims-surface);border:.5px solid var(--dsw-alias-border-l1);border-radius:16px}
.ims-editor-card{padding:24px;min-width:0}
.ims-params-card{padding:22px;position:sticky;top:0}
.ims-prompt{display:block;width:100%;height:250px;min-height:180px;resize:vertical;margin-top:18px;padding:18px;border:.5px solid var(--ims-border);border-radius:12px;background:var(--dsw-alias-specific-input-major);color:var(--ims-text);font-size:15px;line-height:1.75;outline:none;transition:border-color .18s ease,box-shadow .18s ease}
.ims-prompt::placeholder,.ims-input::placeholder,.ims-reference-chip input::placeholder,.ims-search input::placeholder{color:var(--dsw-alias-label-caption)}
.ims-prompt:focus{border-color:var(--ims-accent);box-shadow:0 0 0 3px var(--dsw-alias-interactive-bg-hover-accent)}
.ims-prompt-meta{display:flex;justify-content:space-between;gap:20px;margin-top:9px;color:var(--ims-tertiary);font-size:11px}
.ims-prompt-meta span:last-child{white-space:nowrap;font-variant-numeric:tabular-nums}
.ims-library-bar{display:flex;justify-content:flex-end;margin-top:10px}
.ims-library-toggle{min-height:32px;display:inline-flex;align-items:center;gap:6px;padding:0 11px;border:.5px solid var(--ims-border);border-radius:9px;background:var(--dsw-alias-button-elevated-fill);color:var(--ims-secondary);font-size:11px;font-weight:550;transition:border-color .16s ease,color .16s ease,background .16s ease}
.ims-library-toggle-hint{color:var(--ims-tertiary);font-weight:400}
.ims-rotate-x{transform:rotate(-90deg)}
.ims-library-drawer{margin-top:10px;padding:14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-interactive-bg-hover);min-width:0}
.ims-library-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.ims-library-search{min-width:0;flex:1 1 220px;max-width:none}
.ims-library-chips{display:flex;align-items:center;gap:6px;margin-top:10px;overflow-x:auto;overflow-y:hidden;padding-bottom:4px;scrollbar-width:thin;overscroll-behavior-x:contain}
.ims-library-chip{flex:none;min-height:30px;display:inline-flex;align-items:center;gap:5px;padding:0 10px;border:.5px solid var(--ims-border);border-radius:999px;background:var(--ims-surface);color:var(--ims-secondary);font-size:11px;white-space:nowrap}
.ims-library-chip[aria-pressed="true"]{border-color:var(--ims-accent);background:var(--dsw-alias-button-ghost-active-fill);color:var(--ims-text);font-weight:600}
.ims-library-chip-count{color:var(--ims-tertiary);font-size:10px;font-variant-numeric:tabular-nums}
.ims-library-chip[aria-pressed="true"] .ims-library-chip-count{color:var(--ims-accent)}
.ims-library-notice{margin-top:9px;color:var(--ims-secondary);font-size:11px;overflow-wrap:anywhere}
.ims-library-error{margin-top:9px;color:var(--dsw-alias-state-error-primary);font-size:11px;overflow-wrap:anywhere}
.ims-library-target{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:9px;color:var(--ims-tertiary);font-size:10px;line-height:1.6}
.ims-library-target svg{flex:none}
.ims-library-target strong{color:var(--ims-accent);font-weight:600}
.ims-library-target-hint{color:var(--ims-tertiary)}
.ims-library-body{margin-top:10px;min-height:96px;min-width:0}
/* Compact 4-column desktop grid. The body caps at about five 44px rows (~280px)
   and scrolls internally, so a large library never stretches the page;
   reaching the bottom auto-loads the next Host page. */
.ims-library-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;max-height:280px;overflow-y:auto;overflow-x:hidden;scrollbar-width:thin;overscroll-behavior-y:contain;align-content:start}
.ims-library-entry{min-width:0;height:44px;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:1px;padding:4px 8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--ims-surface);color:var(--ims-secondary);font-size:11px;text-align:left;overflow:hidden}
.ims-library-entry[aria-pressed="true"]{border-color:var(--ims-accent);box-shadow:0 0 0 2px var(--dsw-alias-interactive-bg-hover-accent);color:var(--ims-text)}
.ims-library-entry[aria-pressed="true"] .ims-library-entry-label::before{content:"✓ ";color:var(--ims-accent)}
.ims-library-entry-label{display:block;width:100%;font-weight:550;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ims-library-entry-tag{display:block;width:100%;color:var(--ims-tertiary);font-size:9px;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.ims-library-entry[aria-pressed="true"] .ims-library-entry-tag{color:var(--ims-accent)}
.ims-library-badge{flex:none;padding:0 5px;border-radius:5px;background:var(--dsw-alias-state-business-tertiary);color:var(--ims-accent);font-size:9px;font-weight:600;line-height:15px}
.ims-library-count{margin-left:auto;color:var(--ims-tertiary);font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap}
.ims-library-presets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;min-width:0;max-height:280px;overflow-y:auto;overflow-x:hidden;scrollbar-width:thin;overscroll-behavior-y:contain;align-content:start}
.ims-library-preset{position:relative;display:flex;min-width:0;height:64px;border:.5px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--ims-surface)}
.ims-library-preset-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;padding:7px 26px 7px 10px;border:0;border-radius:9px;background:transparent;color:var(--ims-secondary);text-align:left;overflow:hidden}
.ims-library-preset-delete{position:absolute;top:3px;right:3px;width:20px;height:20px;display:grid;place-items:center;padding:0;border:0;border-radius:6px;background:transparent;color:var(--ims-tertiary);line-height:0}
.ims-library-preset-delete:disabled{opacity:.5}
.ims-library-preset-head{display:flex;align-items:center;gap:6px;min-width:0;max-width:100%}
.ims-library-preset-head strong{min-width:0;font-size:11px;font-weight:600;color:var(--ims-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ims-library-preset-text{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:2px;color:var(--ims-tertiary);font-size:10px;line-height:1.45;overflow-wrap:anywhere}
.ims-library-preset-add{min-height:32px;width:100%;display:inline-flex;align-items:center;justify-content:center;gap:6px;margin-top:9px;padding:0 11px;border:.5px dashed var(--ims-border);border-radius:9px;background:transparent;color:var(--ims-secondary);font-size:11px}
.ims-library-preset-add:disabled{opacity:.55}
.ims-library-preset-save{display:flex;align-items:center;gap:6px;margin-top:9px;min-width:0}
.ims-library-preset-save>.ims-input{flex:1 1 auto;min-width:0;min-height:32px;padding:4px 9px;font-size:11px}
.ims-library-preset-save>.ims-button{flex:none;min-height:32px;padding:0 11px;font-size:11px}
.ims-library-preset-confirm{flex:1 1 auto;min-width:0;color:var(--ims-secondary);font-size:11px;line-height:1.4}
.ims-library-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:96px;padding:18px 10px;color:var(--ims-tertiary);font-size:11px;text-align:center}
.ims-library-more{display:flex;align-items:center;justify-content:center;gap:6px;margin-top:7px;color:var(--ims-tertiary);font-size:10px}
.ims-library-warnings{display:flex;align-items:flex-start;gap:6px;margin-top:9px;color:var(--ims-tertiary);font-size:10px}
.ims-library-warnings svg{flex:none;margin-top:1px}
.ims-library-collapse{min-height:28px;display:inline-flex;align-items:center;gap:5px;margin-top:9px;padding:0 9px;border:0;border-radius:7px;background:transparent;color:var(--ims-tertiary);font-size:10px}
@media(hover:hover){.ims-library-toggle:hover{border-color:var(--ims-accent);color:var(--ims-text)}.ims-library-chip:hover{border-color:var(--ims-accent);color:var(--ims-text)}.ims-library-entry:hover{border-color:var(--ims-accent)}.ims-library-preset:hover{border-color:var(--ims-accent)}.ims-library-preset-delete:hover{background:var(--dsw-alias-code-diff-deleted);color:var(--dsw-alias-state-error-primary)}.ims-library-preset-add:hover{border-color:var(--ims-accent);color:var(--ims-text)}.ims-library-collapse:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--ims-text)}}
@media(max-width:1300px){.ims-library-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:560px){.ims-library-bar{justify-content:stretch}.ims-library-toggle{width:100%;justify-content:center}.ims-library-toggle-hint{display:none}.ims-library-drawer{padding:11px}.ims-library-toolbar{gap:8px}.ims-library-search{flex:1 1 100%}.ims-library-grid,.ims-library-presets{grid-template-columns:repeat(2,minmax(0,1fr))}.ims-library-target-hint{display:none}.ims-library-preset-save{flex-wrap:wrap}.ims-library-preset-save>.ims-input{flex-basis:100%}}
.ims-references{border-top:.5px solid var(--dsw-alias-border-l1);margin-top:22px;padding-top:20px}
.ims-subheading{align-items:center;margin-bottom:13px}
.ims-subheading p{font-size:11px;color:var(--ims-tertiary);margin-top:3px}
.ims-reference-list{display:grid;gap:8px;margin-bottom:10px}
.ims-reference-chip{display:grid;grid-template-columns:44px minmax(0,1fr) 28px;align-items:center;gap:10px;padding:8px;border-radius:10px;background:var(--dsw-alias-interactive-bg-hover)}
.ims-reference-chip>img,.ims-reference-placeholder{width:44px;height:44px;border-radius:8px;object-fit:cover;background:var(--dsw-alias-illustration-background);display:grid;place-items:center;color:var(--ims-tertiary)}
.ims-reference-chip>div{min-width:0}
.ims-reference-chip strong{display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ims-reference-chip input{width:100%;border:0;background:transparent;color:var(--ims-secondary);font-size:11px;padding:3px 0 0;outline:none}
.ims-reference-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.ims-reference-busy{display:inline-flex;align-items:center;gap:7px;color:var(--ims-tertiary);font-size:11px}
.ims-reference-blocked{display:flex;align-items:center;gap:7px;color:var(--ims-tertiary);font-size:11px}
.ims-button{min-height:36px;display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:0 14px;border-radius:9px;border:.5px solid transparent;font-size:12px;font-weight:550;text-decoration:none;transition:background .18s ease,border-color .18s ease,color .18s ease,transform .12s ease;position:relative;white-space:nowrap}
.ims-button:active:not(:disabled){transform:translateY(1px)}
.ims-primary{background:var(--dsw-alias-button-info-fill);color:var(--dsw-alias-label-on-color)}
.ims-secondary{background:var(--dsw-alias-button-elevated-fill);color:var(--ims-secondary);border-color:var(--ims-border)}
.ims-danger{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-on-color)}
.ims-danger-ghost{background:transparent;color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-border-l2)}
.ims-generate{width:100%;min-height:44px;margin-top:20px;font-size:13px;overflow:hidden}
.ims-button-shine{position:absolute;inset:0;background:linear-gradient(110deg,transparent 30%,rgba(255,255,255,.14) 50%,transparent 70%);transform:translateX(-100%);pointer-events:none}
.ims-generate:hover .ims-button-shine{transform:translateX(100%);transition:transform .5s ease}
.ims-generate-note{text-align:center;color:var(--ims-tertiary);font-size:10px;margin-top:8px}
.ims-icon-button{width:30px;height:30px;display:inline-grid;place-items:center;padding:0;border:0;border-radius:8px;background:transparent;color:var(--ims-tertiary);transition:background .16s ease,color .16s ease}
.ims-model-summary{margin:12px 0 18px;padding:12px;border-radius:10px;background:var(--dsw-alias-interactive-bg-hover)}
.ims-model-summary>div:first-child{display:flex;justify-content:space-between;gap:8px}
.ims-model-summary strong{font-size:12px}
.ims-model-summary>div>span{color:var(--ims-tertiary);font-size:11px}
.ims-model-summary p{color:var(--ims-secondary);font-size:11px;margin-top:9px}
.ims-capabilities{display:flex;gap:5px;margin-top:8px;flex-wrap:wrap}
.ims-capabilities span{padding:1px 7px;border-radius:5px;background:var(--dsw-alias-state-business-tertiary);color:var(--ims-accent);font-size:10px}
.ims-field{min-width:0;margin-bottom:13px}
.ims-field-label{display:block;font-size:11px;font-weight:550;color:var(--ims-secondary);margin-bottom:6px}
.ims-required{color:var(--dsw-alias-state-error-primary);margin-left:3px}
.ims-input{display:block;width:100%;min-height:38px;padding:8px 11px;border:.5px solid var(--ims-border);border-radius:8px;background:var(--dsw-alias-specific-input-major);color:var(--ims-text);outline:none;transition:border-color .16s ease,box-shadow .16s ease}
.ims-input:focus{border-color:var(--ims-accent);box-shadow:0 0 0 2px var(--dsw-alias-interactive-bg-hover-accent)}
select.ims-input{cursor:pointer;padding-right:28px}
textarea.ims-input{resize:vertical;line-height:1.55}
.ims-textarea{min-height:72px}
.ims-field-help{display:flex;align-items:flex-start;gap:4px;color:var(--ims-tertiary);font-size:10px;line-height:1.5;margin-top:5px}
.ims-number-wrap{position:relative}
.ims-range-hint{position:absolute;right:9px;bottom:4px;font-size:8px;color:var(--dsw-alias-label-caption);pointer-events:none}
.ims-switch{display:inline-flex;align-items:center;gap:8px;min-height:32px;color:var(--ims-secondary);font-size:11px;cursor:pointer}
.ims-switch>input{position:absolute;opacity:0;pointer-events:none}
.ims-switch-track{width:34px;height:20px;border-radius:10px;padding:2px;background:var(--dsw-alias-border-l4);transition:background .18s ease}
.ims-switch-track>span{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb);transition:transform .18s ease;box-shadow:0 1px 3px rgba(0,0,0,.15)}
.ims-switch>input:checked+.ims-switch-track{background:var(--ims-accent)}
.ims-switch>input:checked+.ims-switch-track>span{transform:translateX(14px)}
.ims-switch>input:focus-visible+.ims-switch-track{outline:2px solid var(--ims-accent);outline-offset:2px}
.ims-dynamic-fields{margin-top:4px}
.ims-advanced-toggle{width:100%;display:flex;align-items:center;gap:5px;padding:9px 0;border:0;border-top:.5px solid var(--dsw-alias-border-l1);background:transparent;color:var(--ims-secondary);font-size:11px;text-align:left}
.ims-advanced-toggle>span{margin-left:auto;color:var(--ims-tertiary)}
.ims-rotate{transform:rotate(90deg)}
.ims-advanced-fields{padding-top:10px;animation:ims-enter .16s ease}
.ims-advanced-fields .ims-field:last-child{margin-bottom:0}
.ims-inline-empty{display:flex;align-items:center;justify-content:center;gap:8px;padding:14px;border-radius:9px;background:var(--dsw-alias-interactive-bg-hover);color:var(--ims-tertiary);font-size:11px;text-align:center}
.ims-alert{display:flex;align-items:flex-start;gap:10px;padding:12px 14px;margin:16px 0;border:1px solid var(--dsw-alias-state-error-secondary);border-radius:10px;background:var(--dsw-alias-code-diff-deleted);color:var(--dsw-alias-state-error-primary)}
.ims-alert>svg{flex:none;margin-top:2px}
.ims-alert strong{font-size:12px}
.ims-alert p{font-size:11px;color:var(--dsw-alias-state-error-primary);margin-top:2px;overflow-wrap:anywhere}
.ims-alert>button{margin-left:auto;border:0;background:transparent;color:inherit;padding:0}
.ims-results{margin-top:20px;padding:24px}
.ims-result-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-top:16px}
.ims-result-card{margin:0;border-radius:12px;overflow:hidden;background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l1)}
.ims-result-card img{display:block;width:100%;max-height:520px;object-fit:contain;background:var(--dsw-alias-illustration-background)}
.ims-result-card figcaption{display:flex;justify-content:space-between;gap:10px;padding:9px 11px;color:var(--ims-tertiary);font-size:10px}
.ims-result-skeleton{min-height:260px;display:grid;place-items:center;align-content:center;gap:14px;border-radius:12px;background:var(--dsw-alias-illustration-background);color:var(--ims-tertiary)}
.ims-spinner{width:16px;height:16px;display:inline-block;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:ims-spin .75s linear infinite;flex:none}
.ims-center-state,.ims-empty{min-height:340px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center;color:var(--ims-secondary);padding:36px}
.ims-center-state{height:100%;min-height:280px}
.ims-center-state p,.ims-empty p{max-width:480px;color:var(--ims-tertiary)}
.ims-empty-art{width:76px;height:76px;display:grid;place-items:center;border-radius:24px;background:var(--dsw-alias-illustration-background);color:var(--ims-accent);margin-bottom:6px}
.ims-page-empty{height:100%;min-height:450px}
.ims-modal-layer{position:fixed;inset:0;width:100%;max-width:none;height:100%;max-height:none;margin:0;padding:0;border:0;background:transparent;overflow:hidden}
.ims-modal-layer:not([open]){display:none}
.ims-modal-layer[open]{display:flex;align-items:center;justify-content:center}
.ims-modal-layer::backdrop{background:transparent}
.ims-modal-backdrop{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:28px;background:var(--dsw-alias-bg-mask-3);animation:ims-fade .16s ease}
.ims-modal{width:min(860px,100%);max-height:min(760px,88vh);display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);border:0;border-radius:18px;box-shadow:var(--dsw-elevation-prominent,0 24px 80px rgba(0,0,0,.28));overflow:hidden}
.ims-gallery-picker{width:min(980px,100%)}
.ims-modal>header{display:flex;justify-content:space-between;align-items:flex-start;padding:20px 22px 14px}
.ims-modal>header p{color:var(--ims-tertiary);font-size:11px;margin-top:4px}
.ims-picker-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:10px;padding:0 22px 22px;overflow:auto}
.ims-picker-grid button{padding:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--ims-surface);color:var(--ims-secondary);text-align:left}
.ims-picker-grid img,.ims-picker-grid video{display:block;width:100%;aspect-ratio:1;object-fit:cover;background:var(--dsw-alias-illustration-background)}
.ims-picker-grid span{display:block;padding:8px;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ims-picker-grid button[aria-pressed="true"]{border-color:var(--ims-accent);box-shadow:0 0 0 2px var(--dsw-alias-interactive-bg-hover-accent)}
.ims-picker-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 22px 18px;border-top:.5px solid var(--dsw-alias-border-l1);color:var(--ims-tertiary);font-size:11px}
.ims-picker-footer .ims-button{flex:none}
.ims-picker-pager{display:flex;gap:8px;flex:none}
.ims-picker-filter{display:inline-flex;align-items:center;gap:6px;color:var(--ims-secondary);font-size:11px;white-space:nowrap;cursor:pointer}
.ims-picker-filter input{margin:0;accent-color:var(--ims-accent)}
.ims-picker-toolbar{padding:0 22px 12px;margin-bottom:0}
.ims-picker-grid button:disabled{cursor:default;opacity:1}
.ims-picker-state{grid-column:1/-1;display:flex;flex-direction:column;align-items:center;gap:8px;padding:28px 12px;color:var(--ims-tertiary);text-align:center}
.ims-gallery-pager{display:flex;align-items:center;justify-content:center;gap:12px;margin-top:22px;color:var(--ims-tertiary);font-size:11px;font-variant-numeric:tabular-nums}
.ims-gallery-pager .ims-button{flex:none}
.ims-gallery-total{margin-left:auto;color:var(--ims-tertiary);font-size:11px;font-variant-numeric:tabular-nums}
.ims-gallery-toolbar{display:flex;align-items:center;gap:10px;margin-bottom:18px;flex-wrap:wrap}
.ims-search{height:38px;min-width:240px;max-width:480px;flex:1;display:flex;align-items:center;gap:8px;padding:0 11px;border:.5px solid var(--ims-border);border-radius:9px;background:var(--dsw-alias-specific-input-major);color:var(--ims-tertiary)}
.ims-search:focus-within{border-color:var(--ims-accent);box-shadow:0 0 0 2px var(--dsw-alias-interactive-bg-hover-accent)}
.ims-search input{min-width:0;flex:1;border:0;outline:0;background:transparent;color:var(--ims-text);font-size:12px}
.ims-search button{display:grid;place-items:center;padding:2px;border:0;background:transparent;color:var(--ims-tertiary)}
.ims-filter{width:auto;min-width:126px}
.ims-gallery-count{margin-left:auto;color:var(--ims-tertiary);font-size:11px;font-variant-numeric:tabular-nums}
.ims-gallery-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:16px}
.ims-art-card{min-width:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:14px;overflow:hidden;background:var(--ims-surface);transition:transform .2s ease,box-shadow .2s ease}
.ims-art-open{display:block;width:100%;height:100%;padding:0;border:0;background:transparent;color:var(--ims-text);text-align:left}
.ims-art-image{display:block;aspect-ratio:1;overflow:hidden;background:var(--dsw-alias-illustration-background)}
.ims-art-image img,.ims-art-image video{display:block;width:100%;height:100%;object-fit:cover;transition:transform .3s ease}
.ims-art-body{display:block;padding:12px}
.ims-art-prompt{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:38px;font-size:12px;line-height:1.55}
.ims-art-meta{display:flex;align-items:center;gap:6px;margin-top:9px;color:var(--ims-tertiary);font-size:9px;white-space:nowrap;overflow:hidden}
.ims-art-meta span:first-child{padding:1px 5px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover)}
.ims-art-meta span:nth-child(2){overflow:hidden;text-overflow:ellipsis}
.ims-art-meta time{margin-left:auto;font-variant-numeric:tabular-nums}
.ims-detail-backdrop{justify-content:flex-end;padding:0}
/* A full-height right drawer reaches the window's top strip, where DSH places the window
   controls (minimise / maximise / close); the drawer's own close button used to render
   underneath them and could not be clicked. DSH publishes --dsh-windows-titlebar-height on
   html for the Windows caption row and insets its own floating panels by that height plus
   20px, so the same step is used here. The 0px fallbacks keep the drawer flush on
   macOS/fullscreen, where no caption row exists. */
.ims-detail{width:min(690px,94vw);display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-prominent,-16px 0 60px rgba(0,0,0,.24));animation:ims-slide .22s ease-out;margin-top:calc(var(--dsh-windows-titlebar-height,0px) + 20px);height:calc(100% - var(--dsh-windows-titlebar-height,0px) - 20px);box-sizing:border-box}
.ims-detail-header{display:flex;justify-content:space-between;align-items:center;padding:20px 24px 14px}.ims-detail-scroll{padding:0 24px 30px;overflow:auto}
.ims-detail-image{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;max-height:62vh;border-radius:12px;overflow:hidden;background:var(--dsw-alias-illustration-background)}
.ims-detail-image img,.ims-detail-image video{display:block;max-width:100%;max-height:62vh;object-fit:contain}
.ims-detail-actions{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 22px}
.ims-detail-section{padding:18px 0;border-top:.5px solid var(--dsw-alias-border-l1)}
.ims-detail-section>h3,.ims-detail-section-title{margin-bottom:10px}
.ims-detail-section-title{display:flex;justify-content:space-between;align-items:center}
.ims-detail-section-title button{display:flex;align-items:center;gap:4px;border:0;background:transparent;color:var(--ims-tertiary);font-size:10px}
.ims-detail-prompt{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ims-secondary);line-height:1.75}
.ims-meta-grid,.ims-param-list{display:grid;grid-template-columns:1fr 1fr;gap:10px 18px;margin:0}
.ims-meta-grid>div,.ims-param-list>div{min-width:0}
.ims-meta-grid dt,.ims-param-list dt{color:var(--ims-tertiary);font-size:10px;margin-bottom:3px}
.ims-meta-grid dd,.ims-param-list dd{margin:0;color:var(--ims-secondary);font-size:11px;overflow-wrap:anywhere}
.ims-param-list{grid-template-columns:1fr}
.ims-param-list>div{display:grid;grid-template-columns:130px 1fr;gap:12px;padding-bottom:6px;border-bottom:.5px dashed var(--dsw-alias-border-l1)}
.ims-reference-meta{list-style:none;margin:0;padding:0;display:grid;gap:7px;color:var(--ims-secondary);font-size:11px}
.ims-reference-meta li{display:flex;align-items:center;gap:7px}
.ims-danger-zone{padding-top:18px;border-top:.5px solid var(--dsw-alias-border-l1)}
.ims-delete-confirm{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:14px;border-radius:10px;background:var(--dsw-alias-code-diff-deleted)}
.ims-delete-confirm p{color:var(--dsw-alias-state-error-primary);font-size:10px;margin-top:4px}
.ims-delete-confirm>div:last-child{display:flex;gap:8px;flex:none}
.ims-preferences{padding:24px;margin-bottom:20px}
.ims-preference-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
.ims-preference-card{display:flex;align-items:flex-start;gap:12px;padding:16px;border-radius:12px;background:var(--dsw-alias-interactive-bg-hover)}
.ims-preference-card>.ims-field{flex:1;margin:0}
.ims-preference-icon{width:32px;height:32px;display:grid;place-items:center;flex:none;border-radius:9px;background:var(--dsw-alias-state-business-tertiary);color:var(--ims-accent)}
.ims-migrate-check{display:flex;align-items:flex-start;gap:7px;margin-top:9px;color:var(--ims-secondary);font-size:10px;cursor:pointer}
.ims-migrate-check input{margin-top:2px;accent-color:var(--ims-accent)}
.ims-config-workspace{display:grid;grid-template-columns:280px minmax(0,1fr);min-height:600px;overflow:hidden}
.ims-config-tree{display:flex;flex-direction:column;min-width:0;padding:20px 14px;border-right:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.ims-tree-heading{padding:0 8px 16px;align-items:center}
.ims-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.ims-tree{flex:1;min-height:0}
.ims-tree-list,.ims-tree-children{list-style:none;margin:0;padding:0}
.ims-tree-row{display:grid;grid-template-columns:22px minmax(0,1fr) 24px;align-items:center;min-height:36px;border-radius:8px;color:var(--ims-secondary)}
.ims-tree-expander,.ims-tree-add{display:grid;place-items:center;width:24px;height:28px;padding:0;border:0;background:transparent;color:var(--ims-tertiary)}
.ims-tree-expander svg{transition:transform .16s ease}
.ims-tree-label{display:flex;align-items:center;gap:7px;min-width:0;height:32px;padding:0;border:0;background:transparent;color:inherit;text-align:left}
.ims-tree-label span,.ims-tree-model span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ims-tree-label i,.ims-tree-model i{margin-left:auto}
.ims-tree-add{opacity:0}
.ims-tree-row:focus-within .ims-tree-add{opacity:1}
.ims-tree-selected,.ims-tree-model.ims-tree-selected{background:var(--dsw-alias-button-ghost-active-fill);color:var(--ims-text)}
.ims-tree-children{margin:2px 0 8px 24px;padding-left:9px;border-left:.5px solid var(--dsw-alias-border-l2)}
.ims-tree-model{display:flex;align-items:center;gap:7px;width:100%;min-height:32px;padding:0 8px;border:0;border-radius:7px;background:transparent;color:var(--ims-secondary);text-align:left;font-size:11px}
.ims-tree-model>svg:first-child{flex:none}
.ims-default-check{color:var(--ims-accent)}
.ims-tree-empty{padding:7px 9px;color:var(--ims-tertiary);font-size:10px}
.ims-tree-add-model{display:flex;align-items:center;gap:5px;margin:4px 8px;padding:3px 0;border:0;background:transparent;color:var(--ims-accent);font-size:10px}
.ims-tree-empty-state{display:grid;place-items:center;gap:8px;padding:32px 10px;color:var(--ims-tertiary);text-align:center}
.ims-add-provider{width:100%;margin-top:16px}
.ims-tree-footnote{display:flex;align-items:flex-start;gap:7px;margin:16px 8px 0;color:var(--ims-tertiary);font-size:9px;line-height:1.6}
.ims-tree-footnote svg{color:var(--dsw-alias-state-success-primary);margin-top:1px;flex:none}
.ims-config-detail{min-width:0;padding:26px 28px}
.ims-settings-editor{max-width:900px;margin:0 auto}
.ims-editor-heading{margin-bottom:24px}
.ims-editor-icon{width:44px;height:44px;display:grid;place-items:center;border-radius:13px;background:var(--dsw-alias-state-business-tertiary);color:var(--ims-accent)}
.ims-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}
.ims-span-2{grid-column:span 2}
.ims-switch-field{display:flex;flex-direction:column;justify-content:flex-end}
.ims-code-input{font-family:var(--dsh-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:11px;white-space:pre;overflow:auto}
.ims-editor-footer{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-top:20px;padding-top:18px;border-top:.5px solid var(--dsw-alias-border-l1)}
.ims-config-section{margin-top:24px;padding-top:20px;border-top:.5px solid var(--dsw-alias-border-l1)}
.ims-config-section>h3,.ims-config-title{margin-bottom:14px}
.ims-config-title{align-items:center}
.ims-parameter-list{display:grid;gap:8px}
.ims-parameter-editor{border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-1)}
.ims-parameter-summary{display:grid;grid-template-columns:18px minmax(0,1fr) 24px;align-items:center;gap:6px;width:100%;min-height:52px;padding:8px 12px;border:0;background:transparent;color:var(--ims-secondary);text-align:left}
.ims-parameter-summary>span:nth-child(2){min-width:0}
.ims-parameter-summary strong,.ims-parameter-summary small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ims-parameter-summary strong{font-size:11px}
.ims-parameter-summary small{color:var(--ims-tertiary);font-size:9px;margin-top:2px}
.ims-parameter-summary>svg{transition:transform .16s ease}
.ims-parameter-index{display:grid;place-items:center;width:20px;height:20px;border-radius:6px;background:var(--dsw-alias-interactive-bg-hover);color:var(--ims-tertiary);font-size:9px}
.ims-parameter-body{padding:14px;border-top:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-interactive-bg-hover)}
.ims-inline-checks{display:flex;align-items:center;gap:18px;font-size:11px;color:var(--ims-secondary)}
.ims-inline-checks label{display:flex;align-items:center;gap:6px;cursor:pointer}
.ims-inline-checks input{accent-color:var(--ims-accent)}
.ims-banner{position:sticky;bottom:0;display:flex;align-items:center;gap:8px;padding:10px 14px;border-radius:10px;margin-top:14px}
.ims-error-banner{background:var(--dsw-alias-code-diff-deleted);color:var(--dsw-alias-state-error-primary)}
.ims-error-banner button{margin-left:auto;border:0;background:transparent;color:inherit;text-decoration:underline}
.ims-toast{position:fixed;left:50%;bottom:26px;z-index:1200;transform:translateX(-50%);display:flex;align-items:center;gap:8px;max-width:min(480px,90vw);padding:10px 16px;border-radius:10px;background:var(--dsw-alias-toast-bg);color:var(--dsw-alias-toast-label);box-shadow:var(--dsw-elevation-panel,0 8px 30px rgba(0,0,0,.2));font-size:12px;animation:ims-toast .2s ease-out}
.ims-nav-icon{display:inline-grid;place-items:center;color:inherit}
.ims-tool-view{--ims-accent:var(--dsw-alias-state-business-primary);--ims-text:var(--dsw-alias-label-primary);--ims-secondary:var(--dsw-alias-label-secondary);--ims-tertiary:var(--dsw-alias-label-tertiary);max-width:680px;margin:6px 0;color:var(--ims-text);font-size:12px}
.ims-tool-heading{display:flex;align-items:center;gap:9px;padding:9px 0}
.ims-tool-heading>div{display:flex;flex-direction:column}
.ims-tool-heading strong{font-size:12px;font-weight:550}
.ims-tool-heading span:not(.ims-tool-icon):not(.ims-spinner){color:var(--ims-tertiary);font-size:10px}
.ims-tool-icon{width:28px;height:28px;display:grid;place-items:center;border-radius:8px;background:var(--dsw-alias-state-business-tertiary);color:var(--ims-accent)}
.ims-tool-done{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-state-success-primary)}
.ims-tool-images{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;margin:4px 0 8px}
.ims-tool-images a,.ims-tool-attachment{display:block;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--dsw-alias-card-fill);color:var(--ims-tertiary);text-decoration:none}
.ims-tool-attachment{min-height:120px;display:grid;place-items:center}
.ims-tool-attachment>span:not(.ims-spinner){display:flex;align-items:center;gap:6px;padding:20px}
.ims-tool-images img{display:block;width:100%;max-height:480px;object-fit:contain;background:var(--dsw-alias-illustration-background)}
.ims-tool-images a>span{display:block;padding:6px 9px;font-size:9px}
.ims-tool-details{margin-top:5px;color:var(--ims-tertiary)}
.ims-tool-details summary{cursor:pointer;font-size:10px}
.ims-tool-details p{white-space:pre-wrap;color:var(--ims-secondary);font-size:11px;margin:7px 0 0}
.ims-field-error{margin:4px 0 0;color:var(--dsw-alias-state-error-primary);font-size:11px}
.ims-input[aria-invalid="true"]{border-color:var(--dsw-alias-state-error-primary)}
.ims-tool-error{margin:4px 0 8px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-code-diff-deleted);color:var(--dsw-alias-state-error-primary);white-space:pre-wrap;overflow-wrap:anywhere}
@media(hover:hover){.ims-tab:hover:not(.ims-active){background:var(--dsw-alias-interactive-bg-hover);color:var(--ims-text)}.ims-primary:hover:not(:disabled){background:var(--dsw-alias-state-info-hover)}.ims-secondary:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover);color:var(--ims-text);border-color:var(--dsw-alias-border-l3)}.ims-danger-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}.ims-icon-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--ims-text)}.ims-tree-row:hover,.ims-tree-model:hover{background:var(--dsw-alias-interactive-bg-hover)}.ims-tree-row:hover .ims-tree-add{opacity:1}.ims-art-card:hover{transform:translateY(-2px);box-shadow:var(--dsw-elevation-soft,0 10px 28px rgba(0,0,0,.12))}.ims-art-card:hover img{transform:scale(1.025)}.ims-picker-grid button:hover{border-color:var(--ims-accent)}.ims-danger:hover:not(:disabled){opacity:.88}}
@media(max-width:1100px){.ims-header-status{display:none}.ims-header{grid-template-columns:1fr auto}.ims-create-grid{grid-template-columns:minmax(0,1fr) 300px;gap:14px}.ims-content{padding:22px}.ims-preference-grid{grid-template-columns:1fr}.ims-config-workspace{grid-template-columns:250px minmax(0,1fr)}.ims-config-detail{padding:22px}}
@media(max-width:820px){.ims-create-grid{grid-template-columns:1fr}.ims-params-card{position:static}.ims-config-workspace{grid-template-columns:1fr}.ims-config-tree{border-right:0;border-bottom:.5px solid var(--dsw-alias-border-l1);max-height:360px;overflow:auto}.ims-tree-footnote{display:none}.ims-form-grid{grid-template-columns:1fr}.ims-span-2{grid-column:span 1}.ims-gallery-grid{grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}.ims-brand p{display:none}.ims-header{padding:0 16px;gap:10px}.ims-tab{padding:0 10px}.ims-content{padding:18px 14px 30px}.ims-preferences,.ims-editor-card,.ims-results{padding:18px}.ims-detail-actions .ims-button{flex:1}.ims-delete-confirm{flex-direction:column;align-items:stretch}.ims-delete-confirm>div:last-child{justify-content:flex-end}}
@media(max-width:560px){.ims-header{height:auto;min-height:64px;grid-template-columns:auto 1fr;padding:8px 10px}.ims-brand-mark{width:34px;height:34px}.ims-brand h1{display:none}.ims-tabs{justify-self:end}.ims-tab{font-size:11px;padding:0 8px;gap:4px}.ims-tab svg{width:15px}.ims-tab-count{display:none}.ims-section-heading h2,.ims-page-heading h2{font-size:16px}.ims-key-hint{display:none}.ims-editor-card{padding:15px}.ims-prompt{height:210px;font-size:14px}.ims-prompt-meta>span:first-child{display:none}.ims-prompt-meta{justify-content:flex-end}.ims-gallery-toolbar{align-items:stretch}.ims-search{min-width:100%;max-width:none}.ims-filter{flex:1;min-width:0}.ims-gallery-count{width:100%;margin:0;text-align:right}.ims-gallery-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.ims-art-body{padding:9px}.ims-art-meta time{display:none}.ims-art-meta span:nth-child(2){display:none}.ims-art-prompt{font-size:11px;min-height:34px}.ims-config-detail{padding:18px 14px}.ims-preferences{padding:16px}.ims-page-heading{align-items:flex-start}.ims-page-heading>.ims-button{padding:0 10px}.ims-page-heading>.ims-button svg{display:none}.ims-preference-card{padding:12px}.ims-modal-backdrop{padding:12px}.ims-picker-grid{grid-template-columns:repeat(2,1fr);padding:0 14px 14px}.ims-detail{width:100vw}.ims-detail-scroll,.ims-detail-header{padding-left:16px;padding-right:16px}.ims-meta-grid{grid-template-columns:1fr}.ims-param-list>div{grid-template-columns:100px 1fr}.ims-detail-actions{display:grid;grid-template-columns:1fr 1fr}.ims-detail-actions .ims-button:first-child{grid-column:span 2}.ims-result-grid{grid-template-columns:1fr}.ims-toast{bottom:16px}.ims-editor-footer{align-items:stretch}.ims-editor-footer .ims-button{flex:1}.ims-config-title{align-items:flex-start}.ims-config-title .ims-button{padding:0 9px}.ims-inline-checks{flex-direction:column;align-items:flex-start;gap:8px}}
@media(pointer:coarse){.ims-button{min-height:44px}.ims-input{min-height:44px}.ims-icon-button{width:44px;height:44px}.ims-tab{min-height:40px}.ims-tree-model{min-height:40px}.ims-tree-add{opacity:1}.ims-library-toggle{min-height:44px}.ims-library-chip{min-height:44px}.ims-library-entry{height:44px}.ims-library-preset{height:64px}.ims-library-preset-delete{width:32px;height:32px;top:2px;right:2px}.ims-library-preset-add{min-height:44px}.ims-library-preset-save>.ims-input,.ims-library-preset-save>.ims-button{min-height:44px}.ims-library-collapse{min-height:44px}}
@media(prefers-reduced-motion:reduce){.ims-root *,.ims-root *::before,.ims-root *::after,.ims-tool-view *{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}.ims-button-shine{display:none}}
@keyframes ims-spin{to{transform:rotate(360deg)}}
@keyframes ims-enter{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}
@keyframes ims-fade{from{opacity:0}to{opacity:1}}
@keyframes ims-slide{from{transform:translateX(30px);opacity:.5}to{transform:translateX(0);opacity:1}}
@keyframes ims-toast{from{opacity:0;transform:translate(-50%,8px)}to{opacity:1;transform:translate(-50%,0)}}
`

let stylesInjected = false

/** Install the shared stylesheet once for the App, sidebar icon and chat tool cards. */
export function ensureStylesInjected(): void {
  if (stylesInjected || typeof document === 'undefined') return
  const style = document.createElement('style')
  style.dataset.imsStyles = 'true'
  style.textContent = styles
  document.head.append(style)
  stylesInjected = true
}
