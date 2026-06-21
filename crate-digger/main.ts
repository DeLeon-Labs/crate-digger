/* Crate Digger */
const obsidian = require('obsidian');

const VIEW_TYPE_CRATE_DIGGER = 'crate-digger-view';

const DEFAULT_SETTINGS = {
  crateMode: 'file',
  cratePath: 'Fragments.md',
  remixesFolder: 'Remixes',
  didSetup: false,
  splitMode: 'stanzas',
  stripHeaders: true,
  stripLinks: true,
  ignoreDates: true,
  footnoteMode: 'hover',
  ignoreRegex: '',
  cardStyle: 'clean',
  boardColor: '',
  cardColor: '',
  noteDensity: 1
};

const COLOR_PRESETS = [
  { value: '', label: 'Use theme' },
  { value: '#fff7d6', label: 'Warm paper' },
  { value: '#f3edff', label: 'Lavender' },
  { value: '#eaf7ef', label: 'Soft green' },
  { value: '#eef6ff', label: 'Soft blue' },
  { value: '#fff0ef', label: 'Soft coral' },
  { value: '#f7f7f2', label: 'Soft gray' }
];

const CUSTOM_COLOR = '__custom__';

const PROMPTS = [
  'Start with an object you can touch and end with something you cannot',
  'Write four lines where the speaker avoids saying what they really mean',
  'Take one image from today and make it older than you are',
  'Use weather as a disguise for grief, desire, or fear',
  'Write from the point of view of something discarded',
  'Remove your cleverest idea and continue from what remains',
  'Begin with a place, then let the place accuse the speaker',
  'Write the next section using only concrete nouns and verbs',
  'Turn a memory into an instruction',
  'Make the chorus simpler than you think it should be'
];

module.exports = class CrateDiggerPlugin extends obsidian.Plugin {
  async onload() {
    await this.loadSettings();
    this.sparkDraft = '';

    this.registerView(VIEW_TYPE_CRATE_DIGGER, (leaf) => new CrateDiggerView(leaf, this));

    this.addRibbonIcon('package-search', 'Open Crate Digger', () => this.activateView());

    this.addCommand({ id: 'open-crate-digger', name: 'Open Crate Digger', callback: () => this.activateView() });

    this.addCommand({
      id: 'open-current-note-in-crate-digger',
      name: 'Open current note in Crate Digger',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        if (!checking) this.activateView(file.path);
        return true;
      }
    });

    this.addSettingTab(new CrateDiggerSettingTab(this.app, this));

    if (!this.settings.didSetup) new OnboardingModal(this.app, this).open();
  }

  async activateView(sourcePath) {
    const leaf = this.app.workspace.getRightLeaf(false) || this.app.workspace.getRightLeaf(true);
    if (!leaf) {
      new obsidian.Notice('Could not open Crate Digger view');
      return;
    }
    await leaf.setViewState({ type: VIEW_TYPE_CRATE_DIGGER, active: true, state: { sourcePath } });
    this.app.workspace.revealLeaf(leaf);
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    if (this.settings.fragmentsFilePath && !this.settings.cratePath) {
      this.settings.cratePath = this.settings.fragmentsFilePath;
    }
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  applyAppearanceToOpenViews() {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_CRATE_DIGGER);
    for (const leaf of leaves) {
      const root = leaf.view && leaf.view.containerEl && leaf.view.containerEl.querySelector('.crate-digger-view');
      if (!root) continue;
      root.toggleClass('is-style-clean', this.settings.cardStyle === 'clean');
      root.toggleClass('is-style-sticky', this.settings.cardStyle === 'sticky');
      root.toggleClass('is-style-scattered', this.settings.cardStyle === 'scattered');
      root.style.setProperty('--crate-board-bg', this.settings.boardColor || '');
      root.style.setProperty('--crate-card-bg', this.settings.cardColor || '');
      root.style.setProperty('--crate-card-min', `${Math.round(170 + (1 - Number(this.settings.noteDensity || 1)) * 80)}px`);
      root.style.setProperty('--crate-gap', `${Math.round(8 + (Number(this.settings.noteDensity || 1) - 0.75) * 16)}px`);
      root.style.setProperty('--crate-font-scale', `${Math.max(0.86, Math.min(1.18, 1 + (1 - Number(this.settings.noteDensity || 1)) * 0.16))}`);
    }
  }

  async refreshOpenViews() {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_CRATE_DIGGER);
    for (const leaf of leaves) {
      const view = leaf.view;
      if (view && typeof view.render === 'function') view.render();
    }
  }

  async ensureCrateTarget() {
    const path = obsidian.normalizePath(this.settings.cratePath || DEFAULT_SETTINGS.cratePath);
    const existing = this.app.vault.getAbstractFileByPath(path);

    if (this.settings.crateMode === 'folder') {
      if (existing instanceof obsidian.TFolder) return existing;
      if (existing) return null;
      try {
        await this.app.vault.createFolder(path);
        return this.app.vault.getAbstractFileByPath(path);
      } catch (error) {
        console.error(error);
        new obsidian.Notice('Could not create crate folder');
        return null;
      }
    }

    if (existing instanceof obsidian.TFile) return existing;
    try {
      return await this.app.vault.create(path, '# Fragments\n\nDrop loose lines, images, titles, scraps, overheard phrases, and unfinished ideas here.\n');
    } catch (error) {
      console.error(error);
      new obsidian.Notice('Could not create crate file');
      return null;
    }
  }
};

class CrateDiggerView extends obsidian.ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.sourceFile = null;
    this.sourceLabel = '';
    this.cards = [];
    this.undoStack = [];
    this.splitMode = plugin.settings.splitMode;
  }

  getViewType() { return VIEW_TYPE_CRATE_DIGGER; }
  getDisplayText() { return 'Crate Digger'; }
  getIcon() { return 'package-search'; }

  async onOpen() {
    const state = this.leaf.getViewState().state || {};
    await this.loadSource(state.sourcePath);
    this.render();
  }

  async loadSource(path) {
    this.sourceFile = null;
    this.sourceLabel = '';
    let text = '';

    if (path) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof obsidian.TFile) {
        this.sourceFile = file;
        this.sourceLabel = file.path;
        text = await this.app.vault.read(file);
      }
    } else if (this.plugin.settings.crateMode === 'folder') {
      const target = await this.plugin.ensureCrateTarget();
      if (target instanceof obsidian.TFolder) {
        const prefix = target.path === '/' ? '' : target.path + '/';
        const files = this.app.vault.getMarkdownFiles().filter((file) => file.path.startsWith(prefix)).slice(0, 100);
        this.sourceLabel = `${target.path} (${files.length} notes)`;
        const chunks = [];
        for (const file of files) {
          const body = await this.app.vault.read(file);
          chunks.push(body);
        }
        text = chunks.join('\n\n');
      }
    } else {
      const target = await this.plugin.ensureCrateTarget();
      if (target instanceof obsidian.TFile) {
        this.sourceFile = target;
        this.sourceLabel = target.path;
        text = await this.app.vault.read(target);
      }
    }

    this.cards = splitIntoCards(text, this.splitMode, this.plugin.settings);
  }

  render() {
    const container = this.containerEl.children[1];
    container.empty();
    container.addClass('crate-digger-view');
    container.toggleClass('is-style-clean', this.plugin.settings.cardStyle === 'clean');
    container.toggleClass('is-style-sticky', this.plugin.settings.cardStyle === 'sticky');
    container.toggleClass('is-style-scattered', this.plugin.settings.cardStyle === 'scattered');
    container.style.setProperty('--crate-board-bg', this.plugin.settings.boardColor || '');
    container.style.setProperty('--crate-card-bg', this.plugin.settings.cardColor || '');
    container.style.setProperty('--crate-card-min', `${Math.round(170 + (1 - Number(this.plugin.settings.noteDensity || 1)) * 80)}px`);
    container.style.setProperty('--crate-gap', `${Math.round(8 + (Number(this.plugin.settings.noteDensity || 1) - 0.75) * 16)}px`);
    container.style.setProperty('--crate-font-scale', `${Math.max(0.86, Math.min(1.18, 1 + (1 - Number(this.plugin.settings.noteDensity || 1)) * 0.16))}`);

    const header = container.createDiv({ cls: 'crate-digger-header' });
    const titleWrap = header.createDiv({ cls: 'crate-digger-title-wrap' });
    titleWrap.createEl('h2', { text: 'Crate Digger' });
    titleWrap.createEl('p', { text: this.sourceLabel || 'Mine and rearrange your fragments' });

    const actions = header.createDiv({ cls: 'crate-digger-actions' });
    this.createButton(actions, 'Spark', () => this.showPrompt(), 'wand-sparkles');
    this.createButton(actions, 'Reload', () => this.reload(), 'refresh-cw');
    this.createButton(actions, 'Shuffle', () => this.shuffleCards(), 'shuffle');
    this.createButton(actions, 'Undo', () => this.undo(), 'undo-2', () => !this.undoStack.length);
    this.createButton(actions, 'Save Remix', () => this.saveRemix(), 'save');
    const visualButton = this.createButton(actions, '', () => this.openVisualMenu(visualButton), 'sliders-horizontal');
    visualButton.setAttr('aria-label', 'Visual settings');
    this.createButton(actions, '', () => this.openSettings(), 'settings');

    const controls = container.createDiv({ cls: 'crate-digger-controls' });
    const modeRow = controls.createDiv({ cls: 'crate-digger-mode-row' });
    this.createModeButton(modeRow, 'Stanzas', 'stanzas');
    this.createModeButton(modeRow, 'Lines', 'lines');

    const board = container.createDiv({ cls: 'crate-digger-board' });

    if (!this.cards.length) {
      const empty = board.createDiv({ cls: 'crate-digger-empty' });
      empty.createEl('h3', { text: 'Nothing to rearrange yet' });
      empty.createEl('p', { text: 'Add fragments separated by blank lines, then reload this view.' });
      return;
    }

    this.cards.forEach((card, index) => {
      const cardEl = board.createDiv({ cls: 'crate-digger-card' });
      cardEl.setAttr('draggable', 'true');
      cardEl.dataset.id = card.id;

      const cardToolbar = cardEl.createDiv({ cls: 'crate-digger-card-toolbar' });
      const number = cardToolbar.createSpan({ cls: 'crate-digger-card-number', text: `${index + 1}` });
      number.setAttr('aria-label', 'Card number');

      const cardActions = cardToolbar.createDiv({ cls: 'crate-digger-card-actions' });
      const pin = cardActions.createEl('button', { text: card.pinned ? 'Pinned' : 'Pin' });
      pin.addClass('crate-digger-card-button');
      if (card.pinned) pin.addClass('is-active');
      pin.onclick = () => { card.pinned = !card.pinned; this.render(); };
      const del = cardActions.createEl('button', { text: '×', cls: 'crate-digger-card-delete' });
      del.setAttr('aria-label', 'Delete card');
      del.onclick = (event) => { event.stopPropagation(); this.deleteCard(card.id); };

      const text = cardEl.createDiv({ cls: 'crate-digger-card-text' });
      text.setAttr('title', 'Click to edit raw text');
      renderCardText(text, card.text, this.plugin.settings, card.footnotes || {});
      text.onclick = () => new EditCardModal(this.app, card, () => this.render()).open();

      cardEl.addEventListener('dragstart', (event) => {
        event.dataTransfer && event.dataTransfer.setData('text/plain', card.id);
        cardEl.addClass('is-dragging');
      });
      cardEl.addEventListener('dragend', () => cardEl.removeClass('is-dragging'));
      cardEl.addEventListener('dragover', (event) => event.preventDefault());
      cardEl.addEventListener('drop', (event) => {
        event.preventDefault();
        const draggedId = event.dataTransfer && event.dataTransfer.getData('text/plain');
        if (!draggedId || draggedId === card.id) return;
        this.moveCard(draggedId, card.id);
      });
    });
  }

  createButton(parent, text, callback, icon, disabledGetter) {
    const button = parent.createEl('button', { text });
    button.addClass('crate-digger-button');
    if (icon) {
      const iconEl = button.createSpan({ cls: 'crate-digger-button-icon' });
      obsidian.setIcon(iconEl, icon);
      if (text) button.prepend(iconEl);
    }
    if (disabledGetter && disabledGetter()) button.disabled = true;
    button.onclick = callback;
    return button;
  }

  createModeButton(parent, text, mode) {
    const button = parent.createEl('button', { text });
    button.addClass('crate-digger-mode-button');
    if (this.splitMode === mode) button.addClass('is-active');
    button.onclick = async () => {
      this.splitMode = mode;
      this.plugin.settings.splitMode = mode;
      await this.plugin.saveSettings();
      await this.reload();
    };
  }

  openVisualMenu(anchorEl) {
    const existing = document.body.querySelector('.crate-digger-visual-menu');
    if (existing) {
      existing.remove();
      return;
    }
    const rect = anchorEl.getBoundingClientRect();
    const menu = document.body.createDiv({ cls: 'crate-digger-visual-menu' });
    menu.style.top = `${rect.bottom + 8}px`;
    menu.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;

    const title = menu.createDiv({ cls: 'crate-digger-visual-title', text: 'Visual settings' });
    this.createVisualDropdown(menu, 'Style', 'cardStyle', [
      ['clean', 'Clean cards'],
      ['sticky', 'Sticky notes'],
      ['scattered', 'Scattered table']
    ]);
    this.createVisualDropdown(menu, 'Board', 'boardColor', COLOR_PRESETS.map((preset) => [preset.value, preset.label]));
    this.createVisualDropdown(menu, 'Cards', 'cardColor', COLOR_PRESETS.map((preset) => [preset.value, preset.label]));

    const densityWrap = menu.createDiv({ cls: 'crate-digger-visual-row' });
    densityWrap.createSpan({ text: 'Density' });
    const slider = densityWrap.createEl('input', { type: 'range' });
    slider.min = '0.75';
    slider.max = '1.5';
    slider.step = '0.05';
    slider.value = String(this.plugin.settings.noteDensity || 1);
    slider.oninput = async () => {
      this.plugin.settings.noteDensity = Number(slider.value);
      this.plugin.applyAppearanceToOpenViews();
      await this.plugin.saveSettings();
    };

    const close = (event) => {
      if (!menu.contains(event.target) && event.target !== anchorEl && !anchorEl.contains(event.target)) {
        menu.remove();
        document.removeEventListener('mousedown', close, true);
      }
    };
    window.setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  createVisualDropdown(parent, label, key, options) {
    const row = parent.createDiv({ cls: 'crate-digger-visual-row' });
    row.createSpan({ text: label });
    const select = row.createEl('select');
    for (const [value, text] of options) {
      select.createEl('option', { value, text });
    }
    select.value = this.plugin.settings[key] || '';
    select.onchange = async () => {
      this.plugin.settings[key] = select.value;
      this.plugin.applyAppearanceToOpenViews();
      await this.plugin.saveSettings();
    };
  }

  openSettings() {
    // Obsidian exposes this internally, and it is widely used by plugins for a settings shortcut.
    this.app.setting.open();
    this.app.setting.openTabById(this.plugin.manifest.id);
  }

  async reload() {
    await this.loadSource(this.sourceFile && this.sourceFile.path);
    this.render();
  }

  shuffleCards() {
    this.pushUndo();
    const pinned = this.cards.filter((card) => card.pinned);
    const movable = this.cards.filter((card) => !card.pinned);
    const shuffled = shuffle(movable);
    this.cards = this.cards.map((card) => card.pinned ? (pinned.shift() || card) : (shuffled.shift() || card));
    this.render();
  }

  moveCard(draggedId, targetId) {
    const from = this.cards.findIndex((card) => card.id === draggedId);
    const to = this.cards.findIndex((card) => card.id === targetId);
    if (from < 0 || to < 0) return;
    this.pushUndo();
    const moved = this.cards.splice(from, 1)[0];
    this.cards.splice(to, 0, moved);
    this.render();
  }

  pushUndo() {
    this.undoStack.push(this.cards.map((card) => ({ ...card })));
    if (this.undoStack.length > 20) this.undoStack.shift();
  }

  undo() {
    const previous = this.undoStack.pop();
    if (!previous) return;
    this.cards = previous;
    this.render();
  }

  deleteCard(cardId) {
    const index = this.cards.findIndex((card) => card.id === cardId);
    if (index < 0) return;
    this.pushUndo();
    this.cards.splice(index, 1);
    this.render();
  }

  showPrompt() {
    const prompt = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
    new PromptModal(this.app, this.plugin, prompt, async () => {
      await this.reload();
    }).open();
  }

  async saveRemix() {
    const body = this.cards.map((card) => card.text.trim()).filter(Boolean).join('\n\n');
    const footnoteBlock = buildFootnoteBlock(this.cards);
    if (!body) {
      new obsidian.Notice('Nothing to save');
      return;
    }
    const folder = this.plugin.settings.remixesFolder || DEFAULT_SETTINGS.remixesFolder;
    await ensureFolder(this.app, folder);
    const source = this.sourceLabel ? `Source: ${this.sourceLabel}` : 'Source: Crate';
    const content = `---\ncrate: ${JSON.stringify(this.plugin.settings.cratePath || '')}\ncreated: ${new Date().toISOString()}\n---\n\n# Remix ${timestampName()}\n\n> [!info] Remix\n> ${source}\n> The crate is read-only. This file is a new output from the current card board.\n\n${body}${footnoteBlock}\n`;
    const filePath = await uniquePath(this.app, obsidian.normalizePath(`${folder}/Remix ${timestampName()}.md`));
    const file = await this.app.vault.create(filePath, content);
    new obsidian.Notice(`Saved remix: ${file.basename}`);
    await this.app.workspace.getLeaf(false).openFile(file);
  }
}


class EditCardModal extends obsidian.Modal {
  constructor(app, card, onSave) {
    super(app);
    this.card = card;
    this.onSave = onSave;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('crate-digger-edit-modal');
    contentEl.createEl('h2', { text: 'Edit card' });
    const textarea = contentEl.createEl('textarea', { cls: 'crate-digger-spark-textarea' });
    textarea.value = this.card.text || '';
    textarea.placeholder = 'Edit the raw fragment text. Inline footnotes can use ^[source or note].';
    new obsidian.Setting(contentEl)
      .addButton((button) => button.setButtonText('Save card').setCta().onClick(() => {
        this.card.text = textarea.value.trim();
        this.close();
        if (this.onSave) this.onSave();
      }))
      .addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()));
  }

  onClose() { this.contentEl.empty(); }
}

class PromptModal extends obsidian.Modal {
  constructor(app, plugin, prompt, onInserted) {
    super(app);
    this.plugin = plugin;
    this.prompt = prompt;
    this.onInserted = onInserted;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('crate-digger-prompt-modal');
    contentEl.createEl('h2', { text: 'Spark' });
    contentEl.createDiv({ cls: 'crate-digger-prompt-callout', text: this.prompt });
    const textarea = contentEl.createEl('textarea', { cls: 'crate-digger-spark-textarea' });
    textarea.placeholder = 'Write into the spark. Closing the modal keeps this draft until Obsidian reloads.';
    textarea.value = this.plugin.sparkDraft || '';
    textarea.oninput = () => { this.plugin.sparkDraft = textarea.value; };

    new obsidian.Setting(contentEl)
      .addButton((button) => button.setButtonText('Save Spark').setCta().onClick(async () => {
        this.plugin.sparkDraft = textarea.value;
        await this.saveSpark();
      }))
      .addButton((button) => button.setButtonText('New remix note').onClick(async () => {
        await this.createPromptRemixNote();
      }))
      .addButton((button) => button.setButtonText('Close').onClick(() => {
        this.plugin.sparkDraft = textarea.value;
        this.close();
      }));
  }

  async createPromptRemixNote() {
    const folderPath = this.plugin.settings.remixesFolder || DEFAULT_SETTINGS.remixesFolder;
    await ensureFolder(this.app, folderPath);
    const content = `---\ncreated: ${new Date().toISOString()}\ntype: remix-prompt\n---\n\n# Remix ${timestampName()}\n\n> [!spark] Spark\n> ${this.prompt.replace(/\n/g, '\n> ')}\n\n`;
    const filePath = await uniquePath(this.app, obsidian.normalizePath(`${folderPath}/Remix ${timestampName()}.md`));
    const file = await this.app.vault.create(filePath, content);
    new obsidian.Notice(`Remix note created: ${file.basename}`);
    this.close();
    await this.app.workspace.getLeaf(false).openFile(file);
    if (this.onInserted) await this.onInserted();
  }

  async saveSpark() {
    const body = (this.plugin.sparkDraft || '').trim();
    if (!body) {
      new obsidian.Notice('Write something first');
      return;
    }
    const folderPath = this.plugin.settings.remixesFolder || DEFAULT_SETTINGS.remixesFolder;
    await ensureFolder(this.app, folderPath);
    const content = `---\ncreated: ${new Date().toISOString()}\ntype: spark\n---\n\n# Spark ${timestampName()}\n\n> [!spark]\n> ${this.prompt.replace(/\n/g, '\n> ')}\n\n${body}\n`;
    const filePath = await uniquePath(this.app, obsidian.normalizePath(`${folderPath}/Spark ${timestampName()}.md`));
    const file = await this.app.vault.create(filePath, content);
    new obsidian.Notice(`Spark saved: ${file.basename}`);
    this.plugin.sparkDraft = '';
    this.close();
    await this.app.workspace.getLeaf(false).openFile(file);
    if (this.onInserted) await this.onInserted();
  }

  onClose() {
    this.contentEl.empty();
  }
}

class OnboardingModal extends obsidian.Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
    this.path = DEFAULT_SETTINGS.cratePath;
    this.mode = DEFAULT_SETTINGS.crateMode;
  }
  onOpen() {
    const { contentEl } = this;
    contentEl.addClass('crate-digger-onboarding-modal');
    contentEl.createEl('h2', { text: 'Welcome to Crate Digger!' });
    contentEl.createEl('p', { text: 'Choose a read-only Crate to mine for raw material, then choose where new Remixes should be saved. Crate Digger never overwrites your source crate.' });

    new obsidian.Setting(contentEl)
      .setName('Crate type')
      .addDropdown((dropdown) => dropdown.addOption('file', 'File').addOption('folder', 'Folder').setValue(this.mode).onChange((value) => { this.mode = value; }));

    new obsidian.Setting(contentEl)
      .setName('Crate path')
      .setDesc('Start typing to choose an existing file or folder, or enter a new path')
      .addText((text) => {
        text.inputEl.addClass('crate-digger-path-input');
        text.inputEl.setAttr('autocomplete', 'off');
        text.inputEl.setAttr('spellcheck', 'false');
        text.setPlaceholder(this.mode === 'folder' ? 'Writing/Fragments' : 'Fragments.md');
        text.setValue(this.path);
        text.onChange((value) => { this.path = value; });
        attachPathSuggestions(this.app, text.inputEl, () => this.mode, (value) => { this.path = value; });
      });

    new obsidian.Setting(contentEl)
      .setName('Remixes folder')
      .setDesc('Start typing to choose an existing folder, or enter a new folder path')
      .addText((text) => {
        text.inputEl.addClass('crate-digger-path-input');
        text.inputEl.setAttr('autocomplete', 'off');
        text.inputEl.setAttr('spellcheck', 'false');
        text.setPlaceholder('Remixes');
        text.setValue(this.plugin.settings.remixesFolder || DEFAULT_SETTINGS.remixesFolder);
        text.onChange((value) => { this.plugin.settings.remixesFolder = obsidian.normalizePath(value || DEFAULT_SETTINGS.remixesFolder); });
        attachPathSuggestions(this.app, text.inputEl, () => 'folder', (value) => { this.plugin.settings.remixesFolder = obsidian.normalizePath(value || DEFAULT_SETTINGS.remixesFolder); });
      });

    new obsidian.Setting(contentEl).addButton((button) => button.setButtonText('Start digging').setCta().onClick(async () => {
      this.plugin.settings.crateMode = this.mode;
      this.plugin.settings.cratePath = obsidian.normalizePath(this.path || DEFAULT_SETTINGS.cratePath);
      this.plugin.settings.didSetup = true;
      await this.plugin.saveSettings();
      await this.plugin.ensureCrateTarget();
      await ensureFolder(this.app, this.plugin.settings.remixesFolder || DEFAULT_SETTINGS.remixesFolder);
      new obsidian.Notice('Crate and Remixes set');
      this.close();
      await this.plugin.activateView();
    }));
  }
  onClose() { this.contentEl.empty(); }
}

class CrateDiggerSettingTab extends obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl('h2', { text: 'Crate Digger' });

    new obsidian.Setting(containerEl)
      .setName('Crate type')
      .setDesc('Use one file for a focused fragments notebook, or one folder for a looser crate of markdown notes')
      .addDropdown((dropdown) => dropdown.addOption('file', 'File').addOption('folder', 'Folder').setValue(this.plugin.settings.crateMode).onChange(async (value) => {
        this.plugin.settings.crateMode = value;
        await this.plugin.saveSettings();
      }));

    new obsidian.Setting(containerEl)
      .setName('Crate path')
      .setDesc('File example: Fragments.md. Folder example: Writing/Fragments')
      .addText((text) => {
        text.setPlaceholder(this.plugin.settings.crateMode === 'folder' ? 'Writing/Fragments' : 'Fragments.md');
        text.setValue(this.plugin.settings.cratePath);
        text.onChange(async (value) => {
          this.plugin.settings.cratePath = obsidian.normalizePath(value || DEFAULT_SETTINGS.cratePath);
          await this.plugin.saveSettings();
        });
        attachPathSuggestions(this.app, text.inputEl, () => this.plugin.settings.crateMode, async (value) => {
          this.plugin.settings.cratePath = obsidian.normalizePath(value || DEFAULT_SETTINGS.cratePath);
          await this.plugin.saveSettings();
        });
      });

    new obsidian.Setting(containerEl)
      .setName('Remixes folder')
      .setDesc('Crate Digger saves new output files here. The Crate stays read-only.')
      .addText((text) => {
        text.setPlaceholder('Remixes');
        text.setValue(this.plugin.settings.remixesFolder || DEFAULT_SETTINGS.remixesFolder);
        text.onChange(async (value) => {
          this.plugin.settings.remixesFolder = obsidian.normalizePath(value || DEFAULT_SETTINGS.remixesFolder);
          await this.plugin.saveSettings();
        });
        attachPathSuggestions(this.app, text.inputEl, () => 'folder', async (value) => {
          this.plugin.settings.remixesFolder = obsidian.normalizePath(value || DEFAULT_SETTINGS.remixesFolder);
          await this.plugin.saveSettings();
        });
      });

    new obsidian.Setting(containerEl)
      .setName('Default split mode')
      .setDesc('Choose whether the workspace starts by splitting on blank-line stanzas or individual lines')
      .addDropdown((dropdown) => dropdown.addOption('stanzas', 'Stanzas').addOption('lines', 'Lines').setValue(this.plugin.settings.splitMode).onChange(async (value) => {
        this.plugin.settings.splitMode = value;
        await this.plugin.saveSettings();
      }));

    new obsidian.Setting(containerEl)
      .setName('Card style')
      .setDesc('Visual treatment for the card board')
      .addDropdown((dropdown) => dropdown.addOption('clean', 'Clean cards').addOption('sticky', 'Sticky notes').addOption('scattered', 'Scattered table').setValue(this.plugin.settings.cardStyle).onChange(async (value) => {
        this.plugin.settings.cardStyle = value;
        this.plugin.applyAppearanceToOpenViews();
        await this.plugin.saveSettings();
      }));

    new obsidian.Setting(containerEl)
      .setName('Note density')
      .setDesc('Lower is larger and airier. Higher is tighter and fits more cards.')
      .addSlider((slider) => slider.setLimits(0.75, 1.5, 0.05).setValue(Number(this.plugin.settings.noteDensity || 1)).setDynamicTooltip().onChange(async (value) => {
        this.plugin.settings.noteDensity = value;
        this.plugin.applyAppearanceToOpenViews();
        await this.plugin.saveSettings();
      }));

    this.addColorSetting(containerEl, 'Board color', 'Background color for the card board', 'boardColor');

    this.addColorSetting(containerEl, 'Card color', 'Background color for cards', 'cardColor');

    new obsidian.Setting(containerEl)
      .setName('Strip headers')
      .setDesc('Remove markdown heading markers and ignore cards that are only headers')
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.stripHeaders).onChange(async (value) => {
        this.plugin.settings.stripHeaders = value;
        await this.plugin.saveSettings();
      }));

    new obsidian.Setting(containerEl)
      .setName('Strip links')
      .setDesc('Turn wiki/markdown links into readable text and ignore cards that are only links')
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.stripLinks).onChange(async (value) => {
        this.plugin.settings.stripLinks = value;
        await this.plugin.saveSettings();
      }));

    new obsidian.Setting(containerEl)
      .setName('Ignore dates')
      .setDesc('Ignore standalone YYYY-MM-DD date cards from daily notes')
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.ignoreDates).onChange(async (value) => {
        this.plugin.settings.ignoreDates = value;
        await this.plugin.saveSettings();
      }));

    new obsidian.Setting(containerEl)
      .setName('Footnotes')
      .setDesc('Choose how footnote markers appear on cards. Definitions stay available when referenced.')
      .addDropdown((dropdown) => dropdown
        .addOption('hover', 'Marker with hover text')
        .addOption('strip', 'Hide marker on cards')
        .addOption('raw', 'Show raw markdown')
        .setValue(this.plugin.settings.footnoteMode || 'hover')
        .onChange(async (value) => {
          this.plugin.settings.footnoteMode = value;
          await this.plugin.saveSettings();
          await this.plugin.refreshOpenViews();
        }));

    new obsidian.Setting(containerEl)
      .setName('Ignore regex')
      .setDesc('Cards matching this JavaScript regex are ignored. Leave blank to disable.')
      .addText((text) => text.setPlaceholder('^#daily|^created:').setValue(this.plugin.settings.ignoreRegex).onChange(async (value) => {
        this.plugin.settings.ignoreRegex = value;
        await this.plugin.saveSettings();
      }));
  }

  addColorSetting(containerEl, name, desc, key) {
    const current = this.plugin.settings[key] || '';
    const presetValues = new Set(COLOR_PRESETS.map((preset) => preset.value));
    const selectValue = presetValues.has(current) ? current : CUSTOM_COLOR;
    let customInput;

    const setting = new obsidian.Setting(containerEl)
      .setName(name)
      .setDesc(desc)
      .addDropdown((dropdown) => {
        COLOR_PRESETS.forEach((preset) => dropdown.addOption(preset.value, preset.label));
        dropdown.addOption(CUSTOM_COLOR, 'Custom...');
        dropdown.setValue(selectValue);
        dropdown.onChange(async (value) => {
          if (value === CUSTOM_COLOR) {
            this.plugin.settings[key] = this.plugin.settings[key] || current || '#f3edff';
            if (customInput) {
              customInput.value = this.plugin.settings[key];
              customInput.toggleClass('crate-digger-color-hidden', false);
            }
          } else {
            this.plugin.settings[key] = value;
            if (customInput) customInput.toggleClass('crate-digger-color-hidden', true);
          }
          this.plugin.applyAppearanceToOpenViews();
          await this.plugin.saveSettings();
        });
      })
      .addText((text) => {
        customInput = text.inputEl;
        text.inputEl.type = 'color';
        text.setValue(current || '#f3edff');
        text.onChange(async (value) => {
          this.plugin.settings[key] = value;
          this.plugin.applyAppearanceToOpenViews();
          await this.plugin.saveSettings();
        });
      });

    if (customInput) {
      customInput.toggleClass('crate-digger-color-hidden', selectValue !== CUSTOM_COLOR);
    }
    setting.settingEl.addClass('crate-digger-color-setting');
  }
}


function attachPathSuggestions(app, inputEl, modeGetter, onChoose) {
  inputEl.addClass('crate-digger-path-input');
  inputEl.setAttr('autocomplete', 'off');
  inputEl.setAttr('autocapitalize', 'off');
  inputEl.setAttr('spellcheck', 'false');

  let menu = null;
  let activeIndex = -1;
  let suggestions = [];

  const removeMenu = () => {
    if (menu) menu.remove();
    menu = null;
    activeIndex = -1;
  };

  const getMatches = (query) => {
    const mode = typeof modeGetter === 'function' ? modeGetter() : modeGetter;
    const rawQuery = (query || '').trim();
    if (!rawQuery) return [];
    const normalizedQuery = rawQuery.toLowerCase();
    const files = app.vault.getMarkdownFiles().map((file) => ({ path: file.path, type: 'file' }));
    const folders = [];
    const seen = new Set();
    obsidian.Vault.recurseChildren(app.vault.getRoot(), (child) => {
      if (child instanceof obsidian.TFolder && child.path && !seen.has(child.path)) {
        seen.add(child.path);
        folders.push({ path: child.path, type: 'folder' });
      }
    });
    const pool = mode === 'folder' ? folders : mode === 'file' ? files : files.concat(folders);
    return pool
      .filter((item) => item.path.toLowerCase().includes(normalizedQuery))
      .sort((a, b) => scorePath(a.path, normalizedQuery) - scorePath(b.path, normalizedQuery) || a.path.localeCompare(b.path))
      .slice(0, 10);
  };

  const choose = (item) => {
    inputEl.value = item.path;
    inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: item.path }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    if (onChoose) onChoose(item.path);
    removeMenu();
  };

  const render = () => {
    removeMenu();
    suggestions = getMatches(inputEl.value);
    if (!suggestions.length) return;

    const rect = inputEl.getBoundingClientRect();
    menu = document.body.createDiv({ cls: 'crate-digger-path-menu' });
    menu.style.left = `${rect.left}px`;
    menu.style.top = `${rect.bottom + 6}px`;
    menu.style.width = `${Math.max(rect.width, 420)}px`;

    suggestions.forEach((item, index) => {
      const row = menu.createDiv({ cls: 'crate-digger-path-menu-item' });
      row.setAttr('role', 'option');
      const icon = row.createSpan({ cls: 'crate-digger-path-menu-icon' });
      obsidian.setIcon(icon, item.type === 'folder' ? 'folder' : 'file-text');
      row.createSpan({ cls: 'crate-digger-path-menu-path', text: item.path });
      row.onmousedown = (event) => {
        event.preventDefault();
        event.stopPropagation();
        choose(item);
      };
      row.onmouseenter = () => {
        activeIndex = index;
        menu.findAll('.crate-digger-path-menu-item').forEach((el, i) => el.toggleClass('is-selected', i === activeIndex));
      };
    });
  };

  inputEl.addEventListener('input', render);
  inputEl.addEventListener('focus', () => {
    if ((inputEl.value || '').trim()) render();
  });
  inputEl.addEventListener('keydown', (event) => {
    if (!menu || !suggestions.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      activeIndex = Math.min(activeIndex + 1, suggestions.length - 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      activeIndex = Math.max(activeIndex - 1, 0);
    } else if (event.key === 'Enter' && activeIndex >= 0) {
      event.preventDefault();
      choose(suggestions[activeIndex]);
      return;
    } else if (event.key === 'Escape') {
      removeMenu();
      return;
    } else {
      return;
    }
    menu.findAll('.crate-digger-path-menu-item').forEach((el, i) => el.toggleClass('is-selected', i === activeIndex));
  });
  inputEl.addEventListener('blur', () => window.setTimeout(removeMenu, 150));
}

function scorePath(path, query) {
  if (!query) return 100;
  const lower = path.toLowerCase();
  if (lower === query) return 0;
  if (lower.startsWith(query)) return 1;
  const base = lower.split('/').pop() || lower;
  if (base.startsWith(query)) return 2;
  return lower.indexOf(query) + 10;
}

function splitIntoCards(text, mode, settings) {
  const withoutFrontmatter = text.replace(/^---[\s\S]*?---\s*/, '').trim();
  const extracted = extractFootnotes(withoutFrontmatter);
  const pieces = mode === 'lines' ? extracted.body.split(/\n+/) : extracted.body.split(/\n\s*\n+/);
  let ignore = null;
  if (settings.ignoreRegex) {
    try { ignore = new RegExp(settings.ignoreRegex); } catch (error) { ignore = null; }
  }
  return pieces
    .map((piece) => cleanPiece(piece.trim(), settings))
    .map((piece) => stripNoiseLines(piece, settings))
    .map((piece) => piece.trim())
    .filter(Boolean)
    .filter((piece) => !ignore || !ignore.test(piece))
    .filter((piece) => !shouldIgnorePiece(piece, settings))
    .filter(Boolean)
    .map((piece, index) => ({ id: `card-${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`, text: piece, pinned: false, footnotes: extracted.footnotes }));
}

function extractFootnotes(text) {
  const footnotes = {};
  const bodyLines = [];
  const lines = text.split('\n');
  let activeId = null;

  for (const line of lines) {
    const match = line.match(/^\[\^([^\]]+)\]:\s*(.*)$/);
    if (match) {
      activeId = match[1].trim();
      footnotes[activeId] = (match[2] || '').trim();
      continue;
    }
    if (activeId && /^\s{2,}\S/.test(line)) {
      footnotes[activeId] = `${footnotes[activeId]} ${line.trim()}`.trim();
      continue;
    }
    activeId = null;
    bodyLines.push(line);
  }

  return { body: bodyLines.join('\n'), footnotes };
}

function isDateOnlyLine(line) {
  const cleaned = (line || '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[>*\s]+/, '')
    .replace(/[>*\s]+$/, '')
    .replace(/\*/g, '')
    .trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(cleaned);
}

function shouldIgnorePiece(piece, settings) {
  const trimmed = piece.trim();
  if (settings.stripHeaders && /^#{1,6}\s+[^\n]+$/.test(trimmed)) return true;
  if (settings.ignoreDates && isDateOnlyLine(trimmed)) return true;
  if (settings.stripLinks) {
    if (/^\[\[[^\]]+\]\]$/.test(trimmed)) return true;
    if (/^\[[^\]]+\]\([^\)]+\)$/.test(trimmed)) return true;
    if (/^https?:\/\/\S+$/.test(trimmed)) return true;
  }
  return false;
}

function cleanPiece(piece, settings) {
  let next = piece;
  if (settings.stripHeaders) next = next.split('\n').map((line) => line.replace(/^#{1,6}\s+/, '')).join('\n');
  if (settings.stripLinks) {
    next = next.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2');
    next = next.replace(/\[\[([^\]]+)\]\]/g, '$1');
    next = next.replace(/\[([^\]]+)\]\([^\)]+\)/g, '$1');
  }
  return next;
}

function stripNoiseLines(piece, settings) {
  if (!settings.ignoreDates) return piece;
  return piece
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => !isDateOnlyLine(line))
    .join('\n');
}

function renderCardText(el, raw, settings, footnotes = {}) {
  el.empty();
  const mode = settings.footnoteMode || (settings.showInlineFootnotes === false ? 'raw' : 'hover');
  if (mode === 'raw') {
    el.innerText = raw || '';
    return;
  }
  if (mode === 'strip') {
    el.innerText = (raw || '').replace(/\^\[[^\]]+\]|\[\^[^\]]+\]/g, '');
    return;
  }
  const text = raw || '';
  const regex = /\^\[([^\]]+)\]|\[\^([^\]]+)\]/g;
  let last = 0;
  let match;
  let count = 1;
  while ((match = regex.exec(text)) !== null) {
    const before = text.slice(last, match.index);
    if (before) el.appendText(before);
    const inlineNote = match[1];
    const refId = match[2];
    const note = inlineNote ? inlineNote.trim() : (footnotes[refId] || `Footnote ${refId}`).trim();
    const marker = inlineNote ? `†${count}` : `†${refId}`;
    const foot = el.createSpan({ cls: 'crate-digger-footnote' });
    foot.createSpan({ cls: 'crate-digger-footnote-marker', text: marker });
    foot.createSpan({ cls: 'crate-digger-footnote-popover', text: note });
    last = regex.lastIndex;
    count += 1;
  }
  const after = text.slice(last);
  if (after) el.appendText(after);
}

function buildFootnoteBlock(cards) {
  const collected = new Map();
  for (const card of cards) {
    const footnotes = card.footnotes || {};
    const regex = /\[\^([^\]]+)\]/g;
    let match;
    while ((match = regex.exec(card.text || '')) !== null) {
      const id = match[1].trim();
      if (footnotes[id] && !collected.has(id)) collected.set(id, footnotes[id]);
    }
  }
  if (!collected.size) return '';
  const lines = Array.from(collected.entries()).map(([id, note]) => `[^${id}]: ${note}`);
  return `\n\n${lines.join('\n')}`;
}

function shuffle(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function dirname(path) {
  const normalized = obsidian.normalizePath(path || '');
  if (!normalized || !normalized.includes('/')) return '';
  return normalized.split('/').slice(0, -1).join('/');
}

async function ensureFolder(app, folderPath) {
  const normalized = obsidian.normalizePath(folderPath || '');
  if (!normalized) return;
  const existing = app.vault.getAbstractFileByPath(normalized);
  if (existing instanceof obsidian.TFolder) return;
  await app.vault.createFolder(normalized);
}

async function uniquePath(app, path) {
  let candidate = obsidian.normalizePath(path);
  if (!app.vault.getAbstractFileByPath(candidate)) return candidate;
  const dot = candidate.lastIndexOf('.');
  const base = dot >= 0 ? candidate.slice(0, dot) : candidate;
  const ext = dot >= 0 ? candidate.slice(dot) : '';
  let index = 2;
  while (app.vault.getAbstractFileByPath(`${base} ${index}${ext}`)) index++;
  return `${base} ${index}${ext}`;
}

function timestampName() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`;
}
