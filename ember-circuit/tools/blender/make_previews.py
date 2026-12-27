"""
make_previews.py — render Cycles studio previews of every car model (to tools/blender/previews/ or $CAR_PREVIEW_DIR).

Run:  blender -b --factory-startup --python make_previews.py -- [model ...]
"""
import sys, os, time
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import bpy
import carlib as C
import common_parts as CP
import build_supercar, build_gt, build_muscle

MODS = {'gt': build_gt, 'super': build_supercar, 'muscle': build_muscle}

def main():
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    keys = [a for a in args if a in MODS] or list(MODS.keys())
    pdir = os.environ.get('CAR_PREVIEW_DIR', os.path.join(HERE, 'previews'))
    os.makedirs(pdir, exist_ok=True)
    for key in keys:
        mod = MODS[key]
        C.reset_scene()
        mod.build()
        wf = CP.make_wheel('wf', mod.AXLES[0]['R'], mod.AXLES[0]['W'], spokes=5, twin=(key != 'muscle'))
        wr = CP.make_wheel('wr', mod.AXLES[1]['R'], mod.AXLES[1]['W'], spokes=5, twin=(key != 'muscle'))
        for ax, wh in zip(mod.AXLES, (wf, wr)):
            for sx in (-1, 1):
                for part in wh.values():
                    o = bpy.data.objects.new('pw_' + part.name, part.data)
                    bpy.context.scene.collection.objects.link(o)
                    o.location = (sx * ax['track'], ax['y'], ax['z'])
        t0 = time.time()
        CP.render_views(os.path.join(pdir, key), CP.DEFAULT_VIEWS[:3])
        print('[preview] %s -> %s (%.1fs)' % (key, pdir, time.time() - t0))

if __name__ == '__main__':
    main()
