set -gx EDITOR nvim
set -gx LANG ja_JP.UTF-8

fish_add_path $HOME/.local/bin $HOME/.cargo/bin $HOME/go/bin /opt/homebrew/bin

if type -q mise
    mise activate fish | source
end
