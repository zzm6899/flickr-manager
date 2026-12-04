# Layout of Flickr-Manager-macOS.dmg, for dmgbuild (https://dmgbuild.readthedocs.io).
# The Release workflow runs:
#   dmgbuild -s packaging/mac/dmg-settings.py -D app="build/Flickr Manager.app" "Flickr Manager" out/Flickr-Manager-macOS.dmg
# Opening it shows the app beside a link to Applications, with an arrow between them.
import os.path

application = defines['app']  # noqa: F821 (dmgbuild provides `defines`)
appname = os.path.basename(application)

format = 'UDZO'
filesystem = 'HFS+'
files = [application]
symlinks = {'Applications': '/Applications'}
icon = os.path.join(application, 'Contents', 'Resources', 'AppIcon.icns')

background = 'builtin-arrow'
window_rect = ((200, 160), (560, 340))
default_view = 'icon-view'
icon_size = 112
text_size = 13
icon_locations = {
    appname: (140, 160),
    'Applications': (420, 160),
}
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
