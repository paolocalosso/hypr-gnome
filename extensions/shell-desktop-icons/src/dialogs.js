// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Paolo Calosso
// Shell modal dialogs: ask for a name (rename, new folder) and confirm a
// destructive action (delete permanently, empty trash).

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as ShellEntry from 'resource:///org/gnome/shell/ui/shellEntry.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

const INVALID_NAME = /[/\0]/;

export const NameDialog = GObject.registerClass(
class NameDialog extends ModalDialog.ModalDialog {
    /**
     * @param {object} params
     * @param {string} params.title
     * @param {string} params.confirmLabel
     * @param {string} params.initialName
     * @param {boolean} params.selectBaseName - select the name without its extension
     * @param {boolean} [params.allowUnchanged] - confirm even if the name was not edited
     * @param {(name: string) => boolean} params.exists - true if the name is taken
     * @param {(name: string) => void} params.onConfirm
     */
    _init(params) {
        super._init({styleClass: 'sdi-name-dialog'});
        this._params = params;

        const content = new Dialog.MessageDialogContent({title: params.title});
        this.contentLayout.add_child(content);

        this._entry = new St.Entry({
            style_class: 'sdi-name-entry',
            text: params.initialName,
            can_focus: true,
            x_expand: true,
        });
        ShellEntry.addContextMenu(this._entry);
        content.add_child(this._entry);

        this._error = new St.Label({style_class: 'sdi-name-error', text: ''});
        content.add_child(this._error);

        this._entry.clutter_text.connect('activate', () => this._confirm());
        this._entry.clutter_text.connect('text-changed', () => this._validate());

        this.addButton({label: _('Cancel'), action: () => this.close(), key: Clutter.KEY_Escape});
        this._confirmButton = this.addButton({
            label: params.confirmLabel,
            action: () => this._confirm(),
            default: true,
        });

        this.setInitialKeyFocus(this._entry.clutter_text);
        this._validate();
    }

    open() {
        const opened = super.open();
        const text = this._entry.clutter_text;
        const name = this._params.initialName;
        const dot = name.lastIndexOf('.');
        const end = this._params.selectBaseName && dot > 0 ? dot : name.length;
        text.set_selection(0, end);
        return opened;
    }

    _name() {
        return this._entry.get_text().trim();
    }

    _validate() {
        const name = this._name();
        let error = '';
        if (name === '')
            error = ' ';
        else if (INVALID_NAME.test(name))
            error = _('Names cannot contain “/”.');
        else if (name === '.' || name === '..')
            error = _('This name is not allowed.');
        else if ((name !== this._params.initialName || this._params.allowUnchanged) &&
            this._params.exists(name))
            error = _('A file with this name already exists.');
        this._error.text = error.trim();
        this._valid = error === '';
        if (this._confirmButton)
            this._confirmButton.reactive = this._valid;
        return this._valid;
    }

    _confirm() {
        // Return reaches both the entry ('activate') and the default button.
        if (this._done || !this._validate())
            return;
        this._done = true;
        const name = this._name();
        this.close();
        if (name !== this._params.initialName || this._params.allowUnchanged)
            this._params.onConfirm(name);
    }
});

export const ConfirmDialog = GObject.registerClass(
class ConfirmDialog extends ModalDialog.ModalDialog {
    /**
     * @param {object} params
     * @param {string} params.title
     * @param {string} params.description
     * @param {string} params.confirmLabel
     * @param {() => void} params.onConfirm
     */
    _init(params) {
        super._init({styleClass: 'sdi-confirm-dialog'});
        const content = new Dialog.MessageDialogContent({
            title: params.title,
            description: params.description,
        });
        this.contentLayout.add_child(content);
        this.addButton({
            label: _('Cancel'),
            action: () => this.close(),
            key: Clutter.KEY_Escape,
            default: true,
        });
        const confirm = this.addButton({
            label: params.confirmLabel,
            action: () => {
                this.close();
                params.onConfirm();
            },
        });
        confirm.add_style_class_name('destructive-action');
    }
});

