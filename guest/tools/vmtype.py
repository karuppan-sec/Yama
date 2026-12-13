#!/usr/bin/python3
# vmtype.py DOMAIN "text" [--enter]  : type text into a libvirt guest console via virsh send-key (US layout)
import subprocess, sys, time
dom, text = sys.argv[1], sys.argv[2]
m = {" ":"KEY_SPACE","/":"KEY_SLASH","\\\\":"KEY_BACKSLASH",".":"KEY_DOT","-":"KEY_MINUS",",":"KEY_COMMA",";":"KEY_SEMICOLON","=":"KEY_EQUAL","'":"KEY_APOSTROPHE","[":"KEY_LEFTBRACE","]":"KEY_RIGHTBRACE","`":"KEY_GRAVE"}
sh = {":":"KEY_SEMICOLON","\"":"KEY_APOSTROPHE","_":"KEY_MINUS","|":"KEY_BACKSLASH","<":"KEY_COMMA",">":"KEY_DOT","?":"KEY_SLASH","{":"KEY_LEFTBRACE","}":"KEY_RIGHTBRACE","+":"KEY_EQUAL","!":"KEY_1","@":"KEY_2","#":"KEY_3","$":"KEY_4","%":"KEY_5","^":"KEY_6","&":"KEY_7","*":"KEY_8","(":"KEY_9",")":"KEY_0","~":"KEY_GRAVE"}
def send(*keys): subprocess.run(["virsh","-c","qemu:///system","send-key",dom,"--holdtime","30",*keys],check=True,stdout=subprocess.DEVNULL); time.sleep(0.03)
for ch in text:
    if ch.isalpha(): send(*(["KEY_LEFTSHIFT"] if ch.isupper() else []), "KEY_"+ch.upper())
    elif ch.isdigit(): send("KEY_"+ch)
    elif ch in m: send(m[ch])
    elif ch in sh: send("KEY_LEFTSHIFT", sh[ch])
    else: raise SystemExit("no key for %r" % ch)
if "--enter" in sys.argv: send("KEY_ENTER")
